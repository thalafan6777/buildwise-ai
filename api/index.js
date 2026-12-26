
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'buildwise-private';
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_DATA_BYTES = 3 * 1024 * 1024;
const isProduction = process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';

function config() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Server is missing Supabase environment variables.');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') throw new Error('SUPABASE_URL must use HTTPS.');
  return { url: url.replace(/\/$/, ''), key };
}

function json(res, status, payload, extra = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  for (const [key, value] of Object.entries(extra)) res.setHeader(key, value);
  res.end(JSON.stringify(payload));
}

function checkSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;

  try {
    const expectedHost = String(
      req.headers['x-forwarded-host'] || req.headers.host || ''
    ).split(',')[0].trim().toLowerCase();

    const originUrl = new URL(origin);

    return (
      originUrl.host.toLowerCase() === expectedHost &&
      originUrl.protocol === 'https:'
    ) || (
      !isProduction &&
      originUrl.host.toLowerCase() === expectedHost &&
      originUrl.protocol === 'http:'
    );
  } catch {
    return false;
  }
}

async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');

  let raw = '';

  for await (const chunk of req) {
    raw += chunk.toString('utf8');

    if (raw.length > MAX_DATA_BYTES + 10000) {
      throw Object.assign(new Error('Request too large.'), { status: 413 });
    }
  }

  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw Object.assign(new Error('Invalid JSON request.'), { status: 400 });
  }
}

function cleanText(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

function cleanFileName(value) {
  return path.basename(String(value || 'file'))
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .slice(0, 120) || 'file';
}

const allowedFiles = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.pdf', 'application/pdf'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.txt', 'text/plain']
]);

async function authContext(req, res) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer\s+(.+)$/i);

  if (!match) return null;

  const accessToken = match[1].trim();

  if (!accessToken || accessToken.length > 10000) return null;

  const { url, key } = config();
  const { createClient } = await import('@supabase/supabase-js');

  const scoped = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    }
  });

  const { data: auth, error: authError } = await scoped.auth.getUser(accessToken);

  if (authError || !auth?.user?.id) {
    console.warn(
      'BuildWise auth verification failed:',
      authError?.message || 'No verified user'
    );
    return null;
  }

  const user = {
    id: auth.user.id,
    email: auth.user.email || null
  };

  const membership = await scoped
    .from('company_members')
    .select('company_id,role')
    .eq('user_id', user.id)
    .maybeSingle();

  if (membership.error || !membership.data) {
    console.warn(
      'BuildWise membership lookup failed:',
      membership.error?.message || 'No membership'
    );
    return null;
  }

  const companyResult = await scoped
    .from('companies')
    .select('id,name,owner_name,email,phone,created_at')
    .eq('id', membership.data.company_id)
    .single();

  if (companyResult.error || !companyResult.data) {
    console.warn(
      'BuildWise company lookup failed:',
      companyResult.error?.message || 'No company'
    );
    return null;
  }

  return {
    user,
    supabase: scoped,
    company: companyResult.data,
    role: membership.data.role,
    profile: {
      companyID: companyResult.data.id,
      company: companyResult.data.name,
      owner: companyResult.data.owner_name,
      email: companyResult.data.email,
      phone: companyResult.data.phone,
      registeredOn: companyResult.data.created_at
    }
  };
}

function ensureCompany(ctx, requested) {
  return !!ctx &&
    typeof requested === 'string' &&
    requested === ctx.company.id;
}

function allowedPayload(input) {
  const allowed = [
    'projects',
    'workers',
    'materials',
    'tasks',
    'wageRecords',
    'problems'
  ];

  const clean = {};

  for (const key of allowed) {
    clean[key] = Array.isArray(input?.[key]) ? input[key] : [];
  }

  const size = Buffer.byteLength(JSON.stringify(clean), 'utf8');

  if (size > MAX_DATA_BYTES) {
    throw Object.assign(
      new Error('Workspace data exceeds the 3 MB limit.'),
      { status: 413 }
    );
  }

  return clean;
}

module.exports = async function handler(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  const url = new URL(
    req.url,
    `https://${req.headers.host || 'localhost'}`
  );

  const rewrittenPath = url.searchParams.get('__path');

  let routePath = url.pathname;

  if (rewrittenPath !== null) {
    const parts = rewrittenPath.split('/').filter(Boolean);

    routePath = parts[0] === 'api'
      ? '/' + parts.join('/')
      : '/api/' + parts.join('/');
  }

  const p = routePath.split('/').filter(Boolean).map(part => {
    try {
      return decodeURIComponent(part);
    } catch {
      return '';
    }
  });

  const method = (req.method || 'GET').toUpperCase();

  try {
    if (method === 'GET' && routePath === '/api/health') {
      return json(res, 200, {
        ok: true,
        service: 'BuildWise API'
      });
    }

    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
      !checkSameOrigin(req)
    ) {
      return json(res, 403, {
        error: 'Cross-site request blocked. Refresh the page and try again.'
      });
    }

    // All remaining endpoints require an authenticated server-verified user.
    const ctx = await authContext(req, res);

    if (!ctx) {
      return json(res, 401, {
        error: 'Your session has expired. Please sign in again.'
      });
    }

    // GET/PUT /api/data/:companyID
    if (
      p[0] === 'api' &&
      p[1] === 'data' &&
      p.length === 3
    ) {
      const companyID = p[2];

      if (
        ctx.role === 'client' ||
        !ensureCompany(ctx, companyID)
      ) {
        return json(res, 403, {
          error: 'You cannot access this company workspace.'
        });
      }

      if (method === 'GET') {
        const result = await ctx.supabase
          .from('workspace_data')
          .select('payload')
          .eq('company_id', companyID)
          .single();

        if (result.error) {
          return json(res, 500, {
            error: 'Could not load workspace data.'
          });
        }

        return json(res, 200, result.data.payload || {});
      }

      if (method === 'PUT') {
        const input = await body(req);
        const payload = allowedPayload(input);

        const result = await ctx.supabase
          .from('workspace_data')
          .upsert(
            {
              company_id: companyID,
              payload,
              updated_at: new Date().toISOString()
            },
            { onConflict: 'company_id' }
          );

        if (result.error) {
          return json(res, 500, {
            error: 'Could not save workspace data.'
          });
        }

        return json(res, 200, {
          ok: true,
          savedAt: new Date().toISOString()
        });
      }
    }

    // GET /api/files/:companyID
    // GET /api/files/:companyID/:fileId
    if (
      p[0] === 'api' &&
      p[1] === 'files' &&
      (p.length === 3 || p.length === 4) &&
      method === 'GET'
    ) {
      const companyID = p[2];

      if (
        ctx.role === 'client' ||
        !ensureCompany(ctx, companyID)
      ) {
        return json(res, 403, {
          error: 'You cannot access this company workspace.'
        });
      }

      // List files.
      if (p.length === 3) {
        const result = await ctx.supabase
          .from('stored_files')
          .select(
            'id,name,content_type,size_bytes,project_name,uploaded_at'
          )
          .eq('company_id', companyID)
          .eq('status', 'ready')
          .order('uploaded_at', { ascending: false })
          .limit(500);

        if (result.error) {
          return json(res, 500, {
            error: 'Could not list stored files.'
          });
        }

        return json(
          res,
          200,
          result.data.map(f => ({
            id: f.id,
            name: f.name,
            type: f.content_type,
            size: f.size_bytes,
            projectName: f.project_name,
            uploadedAt: f.uploaded_at
          }))
        );
      }

      // Generate a short-lived download URL.
      const fileId = p[3];

      const record = await ctx.supabase
        .from('stored_files')
        .select('storage_path,name')
        .eq('id', fileId)
        .eq('company_id', companyID)
        .eq('status', 'ready')
        .maybeSingle();

      if (record.error || !record.data) {
        return json(res, 404, {
          error: 'File not found.'
        });
      }

      const signed = await ctx.supabase.storage
        .from(BUCKET)
        .createSignedUrl(record.data.storage_path, 300);

      if (signed.error || !signed.data?.signedUrl) {
        return json(res, 500, {
          error: 'Could not open this file.'
        });
      }

      return json(res, 200, {
        url: signed.data.signedUrl
      });
    }

    // DELETE /api/files/:companyID/:fileId
    if (
      p[0] === 'api' &&
      p[1] === 'files' &&
      p.length === 4 &&
      method === 'DELETE'
    ) {
      const companyID = p[2];
      const fileId = p[3];

      // Only owners and managers can delete files.
      if (
        !ensureCompany(ctx, companyID) ||
        !['owner', 'manager'].includes(ctx.role)
      ) {
        return json(res, 403, {
          error: 'Only company owners and managers can delete stored files.'
        });
      }

      // Find the file record belonging to this company.
      const record = await ctx.supabase
        .from('stored_files')
        .select('id,storage_path')
        .eq('id', fileId)
        .eq('company_id', companyID)
        .eq('status', 'ready')
        .maybeSingle();

      if (record.error || !record.data) {
        return json(res, 404, {
          error: 'File not found.'
        });
      }

      // Remove the actual object from private Supabase Storage.
      const removed = await ctx.supabase.storage
        .from(BUCKET)
        .remove([record.data.storage_path]);

      if (removed.error) {
        console.error(
          'Storage delete failed:',
          removed.error.message
        );

        return json(res, 502, {
          error: 'Could not delete file from storage.'
        });
      }

      // Remove the database record after successful storage deletion.
      const deleted = await ctx.supabase
        .from('stored_files')
        .delete()
        .eq('id', fileId)
        .eq('company_id', companyID);

      if (deleted.error) {
        console.error(
          'Database delete failed:',
          deleted.error.message
        );

        return json(res, 500, {
          error: 'File removed from storage, but its database record could not be deleted.'
        });
      }

      return json(res, 200, {
        ok: true
      });
    }

    // POST /api/upload/:companyID
    if (
      p[0] === 'api' &&
      p[1] === 'upload' &&
      p.length === 3 &&
      method === 'POST'
    ) {
      const companyID = p[2];

      if (
        ctx.role === 'client' ||
        !ensureCompany(ctx, companyID)
      ) {
        return json(res, 403, {
          error: 'You cannot upload to this company workspace.'
        });
      }

      const input = await body(req);
      const name = cleanFileName(input.name);
      const extension = path.extname(name).toLowerCase();
      const expectedType = allowedFiles.get(extension);
      const size = Number(input.size);

      const projectId = cleanText(input.projectId, 120);
      const projectName = cleanText(input.projectName, 160);

      if (!expectedType || !projectId || !projectName) {
        return json(res, 415, {
          error: 'Choose a supported file and a project.'
        });
      }

      if (
        !Number.isSafeInteger(size) ||
        size < 1 ||
        size > MAX_FILE_BYTES
      ) {
        return json(res, 413, {
          error: 'File must be between 1 byte and 20 MB.'
        });
      }

      const suppliedType = cleanText(input.type, 120).split(';')[0];

      if (
        suppliedType &&
        suppliedType !== 'application/octet-stream' &&
        suppliedType !== expectedType
      ) {
        return json(res, 415, {
          error: 'File content type does not match its extension.'
        });
      }

      const id = crypto.randomUUID();
      const storagePath = `${companyID}/${id}/${name}`;

      const signed = await ctx.supabase.storage
        .from(BUCKET)
        .createSignedUploadUrl(storagePath, { upsert: false });

      if (signed.error || !signed.data?.token) {
        return json(res, 500, {
          error: 'Could not prepare secure file upload.'
        });
      }

      const inserted = await ctx.supabase
        .from('stored_files')
        .insert({
          id,
          company_id: companyID,
          storage_path: storagePath,
          name,
          content_type: expectedType,
          size_bytes: size,
          project_id: projectId,
          project_name: projectName,
          status: 'pending'
        });

      if (inserted.error) {
        return json(res, 500, {
          error: 'Could not register the file upload.'
        });
      }

      const { url: storageUrl } = config();

      const encodedPath = storagePath
        .split('/')
        .map(encodeURIComponent)
        .join('/');

      const uploadUrl =
        `${storageUrl}/storage/v1/object/upload/sign/` +
        `${encodeURIComponent(BUCKET)}/${encodedPath}` +
        `?token=${encodeURIComponent(signed.data.token)}`;

      return json(res, 201, {
        ok: true,
        id,
        path: storagePath,
        token: signed.data.token,
        uploadUrl
      });
    }

    // POST /api/upload-complete/:companyID
    if (
      p[0] === 'api' &&
      p[1] === 'upload-complete' &&
      p.length === 3 &&
      method === 'POST'
    ) {
      const companyID = p[2];

      if (
        ctx.role === 'client' ||
        !ensureCompany(ctx, companyID)
      ) {
        return json(res, 403, {
          error: 'You cannot complete this upload.'
        });
      }

      const input = await body(req);
      const id = cleanText(input.id, 50);

      const row = await ctx.supabase
        .from('stored_files')
        .select('storage_path,size_bytes')
        .eq('id', id)
        .eq('company_id', companyID)
        .eq('status', 'pending')
        .maybeSingle();

      if (row.error || !row.data) {
        return json(res, 404, {
          error: 'Pending upload not found.'
        });
      }

      const folder = `${companyID}/${id}`;

      const listed = await ctx.supabase.storage
        .from(BUCKET)
        .list(folder, { limit: 5 });

      const filename = row.data.storage_path.split('/').pop();

      const stored = listed.data?.find(
        item => item.name === filename
      );

      if (listed.error || !stored) {
        return json(res, 409, {
          error: 'Upload is not present in private storage yet.'
        });
      }

      const actualSize = Number(stored.metadata?.size || 0);

      if (
        !actualSize ||
        actualSize > MAX_FILE_BYTES ||
        actualSize !== Number(row.data.size_bytes)
      ) {
        await ctx.supabase.storage
          .from(BUCKET)
          .remove([row.data.storage_path]);

        return json(res, 413, {
          error: 'Stored file size could not be verified or exceeds the 20 MB limit.'
        });
      }

      const updated = await ctx.supabase
        .from('stored_files')
        .update({ status: 'ready' })
        .eq('id', id)
        .eq('company_id', companyID);

      if (updated.error) {
        return json(res, 500, {
          error: 'Could not finish registering the uploaded file.'
        });
      }

      return json(res, 200, {
        ok: true
      });
    }

    // Owner email notifications.
    if (
      method === 'POST' &&
      routePath === '/api/send-notification'
    ) {
      if (
        !process.env.MAILERSEND_API_KEY ||
        !process.env.MAILERSEND_FROM_EMAIL
      ) {
        return json(res, 503, {
          error: 'Email notifications are not configured yet.'
        });
      }

      const input = await body(req);
      const eventTitle = cleanText(input.eventTitle, 120);
      const details = cleanText(input.details, 3000);

      if (!eventTitle || !details) {
        return json(res, 400, {
          error: 'Notification title and details are required.'
        });
      }

      const mail = await fetch(
        'https://api.mailersend.com/v1/email',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.MAILERSEND_API_KEY}`,
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify({
            from: {
              email: process.env.MAILERSEND_FROM_EMAIL,
              name: cleanText(
                process.env.MAILERSEND_FROM_NAME || 'BuildWise AI',
                80
              )
            },
            to: [{
              email: ctx.company.email,
              name: ctx.company.owner_name
            }],
            subject: `BuildWise: ${eventTitle}`,
            text:
              `Hello ${ctx.company.owner_name},\n\n` +
              `${eventTitle}\n\n${details}\n\n` +
              `Company: ${ctx.company.name}\n\nBuildWise AI`
          })
        }
      );

      if (!mail.ok) {
        return json(res, 502, {
          error: 'Email provider could not accept the notification.'
        });
      }

      return json(res, 200, {
        ok: true,
        message: 'Notification accepted.'
      });
    }

    return json(res, 404, {
      error: 'API route not found.'
    });

  } catch (error) {
    console.error(
      'BuildWise API error:',
      error?.message || error
    );

    return json(
      res,
      error.status || 500,
      {
        error: error.status
          ? error.message
          : 'The request could not be completed.'
      }
    );
  }
};
