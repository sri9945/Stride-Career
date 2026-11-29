/**
 * Google Workspace API Client (Client-side Bearer token authentication)
 * Supports Gmail, Google Calendar, Google Tasks, Google Forms, and Google Meet.
 * Note: Every mutating/sending operation must be confirmed by the user in a modal before invoking these helpers.
 */

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toBase64Standard(str: string): string {
  const bytes = new TextEncoder().encode(str);
  return bytesToBase64(bytes);
}

function wrapBase64Lines(b64: string, lineLen = 76): string {
  const clean = b64.replace(/[\r\n\s]/g, '');
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += lineLen) {
    lines.push(clean.slice(i, i + lineLen));
  }
  return lines.join('\r\n');
}

function encodeMimeHeaderSubject(subject: string): string {
  const clean = subject.replace(/[\r\n]+/g, ' ').trim();
  // RFC 2047 UTF-8 Base64 encoding when subject contains non-ASCII chars (e.g. em-dash, ₹)
  if (/[^\x20-\x7E]/.test(clean)) {
    return `=?UTF-8?B?${toBase64Standard(clean)}?=`;
  }
  return clean;
}

export function getGmailSentUrl(messageOrThreadId: string): string {
  if (!messageOrThreadId) return 'https://mail.google.com/mail/u/0/#sent';
  return `https://mail.google.com/mail/u/0/#sent/${encodeURIComponent(messageOrThreadId)}`;
}

export function getGmailMessageUrl(messageOrThreadId: string): string {
  if (!messageOrThreadId) return 'https://mail.google.com/mail/u/0/#inbox';
  return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(messageOrThreadId)}`;
}

async function workspaceFetch<T>(url: string, accessToken: string, init?: RequestInit): Promise<T> {
  if (!accessToken) {
    throw new Error(
      'Google Workspace session expired. Click "Reconnect Google Workspace" at the top to authorize Gmail & Calendar.'
    );
  }
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) {
      throw new Error(
        'Your Google Workspace token expired. Click "Reconnect Google Workspace" at the top and retry.'
      );
    }
    const msg =
      (data as { error?: { message?: string } })?.error?.message ||
      `Workspace API error (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export interface GmailPdfAttachment {
  filename: string;
  mimeType: 'application/pdf';
  base64: string;
}

// --- 1. Gmail API (Mandatory Resume PDF Attachment via multipart/mixed MIME) ---
export async function sendGmailApplication(
  accessToken: string,
  params: {
    to: string;
    subject: string;
    body: string;
    attachment: GmailPdfAttachment;
  }
): Promise<{ id: string; threadId: string; sentUrl: string; attachedFilename: string }> {
  const cleanTo = params.to.replace(/[\r\n]/g, '').trim();
  if (!cleanTo || !cleanTo.includes('@')) {
    throw new Error('A valid recipient email address is required to send via Gmail.');
  }
  if (!params.attachment || !params.attachment.base64 || params.attachment.base64.length < 32) {
    throw new Error('A generated Resume PDF attachment is mandatory before sending any application email.');
  }

  const safeFilename =
    (params.attachment.filename || 'Resume.pdf')
      .replace(/["\\\r\n]/g, '')
      .replace(/\.pdf$/i, '') + '.pdf';

  const encodedSubject = encodeMimeHeaderSubject(params.subject || 'Job Application');
  const encodedBody = wrapBase64Lines(toBase64Standard(params.body || ''));
  const encodedPdf = wrapBase64Lines(params.attachment.base64);
  const boundary = `stride_resume_boundary_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const mime = [
    `To: ${cleanTo}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    encodedBody,
    '',
    `--${boundary}`,
    `Content-Type: application/pdf; name="${safeFilename}"`,
    `Content-Disposition: attachment; filename="${safeFilename}"`,
    'Content-Transfer-Encoding: base64',
    '',
    encodedPdf,
    '',
    `--${boundary}--`,
  ].join('\r\n');

  const raw = toBase64Url(mime);
  const sent = await workspaceFetch<{ id: string; threadId: string }>(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({ raw }),
    }
  );
  return {
    ...sent,
    sentUrl: getGmailSentUrl(sent.id),
    attachedFilename: safeFilename,
  };
}

export interface GmailMessagePreview {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  to?: string;
  date: string;
  snippet: string;
  gmailUrl: string;
}

export async function fetchSentApplicationEmails(
  accessToken: string
): Promise<GmailMessagePreview[]> {
  // Query Gmail SENT label for application/internship/Stride messages first; fall back to latest SENT messages
  const q = encodeURIComponent(
    '(Application OR Internship OR Stride OR Resume OR Cover Letter OR Role OR Position) newer_than:60d'
  );
  let list = await workspaceFetch<{ messages?: Array<{ id: string; threadId?: string }> }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?labelIds=SENT&maxResults=10&q=${q}`,
    accessToken
  );

  if (!list.messages || list.messages.length === 0) {
    list = await workspaceFetch<{ messages?: Array<{ id: string; threadId?: string }> }>(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages?labelIds=SENT&maxResults=8',
      accessToken
    );
  }

  const ids = list.messages ?? [];
  if (ids.length === 0) return [];

  return Promise.all(
    ids.slice(0, 8).map(async (m) => {
      const msg = await workspaceFetch<{
        id: string;
        threadId?: string;
        snippet?: string;
        payload?: { headers?: Array<{ name: string; value: string }> };
      }>(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=To&metadataHeaders=From&metadataHeaders=Date`,
        accessToken
      );
      const headers = msg.payload?.headers ?? [];
      const getHeader = (name: string) =>
        headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
      return {
        id: msg.id,
        threadId: msg.threadId || msg.id,
        subject: getHeader('Subject') || '(No Subject)',
        from: getHeader('From') || 'Me',
        to: getHeader('To') || '',
        date: getHeader('Date') || '',
        snippet: msg.snippet || '',
        gmailUrl: getGmailSentUrl(msg.id),
      };
    })
  );
}

export async function fetchCareerGmailUpdates(accessToken: string): Promise<GmailMessagePreview[]> {
  const q = encodeURIComponent(
    '(interview OR application OR internship OR shortlisted OR recruiter OR naukri OR internshala OR linkedin OR unstop OR wellfound OR "thank you for applying") newer_than:45d'
  );
  const list = await workspaceFetch<{ messages?: Array<{ id: string }> }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=10&q=${q}`,
    accessToken
  );

  const ids = list.messages ?? [];
  if (ids.length === 0) return [];

  const previews = await Promise.all(
    ids.slice(0, 8).map(async (m) => {
      const msg = await workspaceFetch<{
        id: string;
        threadId?: string;
        snippet?: string;
        payload?: { headers?: Array<{ name: string; value: string }> };
      }>(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
        accessToken
      );
      const headers = msg.payload?.headers ?? [];
      const getHeader = (name: string) =>
        headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
      return {
        id: msg.id,
        threadId: msg.threadId || msg.id,
        subject: getHeader('Subject') || '(No Subject)',
        from: getHeader('From') || 'Unknown Sender',
        date: getHeader('Date') || '',
        snippet: msg.snippet || '',
        gmailUrl: getGmailMessageUrl(msg.threadId || msg.id),
      };
    })
  );

  return previews;
}

// --- 2. Google Calendar API ---
export interface CalendarEventSummary {
  id: string;
  summary: string;
  start: string;
  htmlLink?: string;
}

export async function listUpcomingCalendarEvents(accessToken: string): Promise<CalendarEventSummary[]> {
  const timeMin = encodeURIComponent(new Date().toISOString());
  const data = await workspaceFetch<{
    items?: Array<{
      id: string;
      summary?: string;
      htmlLink?: string;
      start?: { dateTime?: string; date?: string };
    }>;
  }>(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${timeMin}&maxResults=10&singleEvents=true&orderBy=startTime`,
    accessToken
  );

  return (data.items ?? []).map((ev) => ({
    id: ev.id,
    summary: ev.summary || 'Untitled Event',
    start: ev.start?.dateTime || ev.start?.date || '',
    htmlLink: ev.htmlLink,
  }));
}

export async function createCalendarDeadlineEvent(
  accessToken: string,
  params: {
    title: string;
    description: string;
    startIso: string;
    reminderMinutes: number;
  }
): Promise<{ id: string; htmlLink?: string }> {
  const startDate = new Date(params.startIso);
  const endDate = new Date(startDate.getTime() + 45 * 60 * 1000);

  return workspaceFetch<{ id: string; htmlLink?: string }>(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        summary: params.title,
        description: params.description,
        start: { dateTime: startDate.toISOString() },
        end: { dateTime: endDate.toISOString() },
        reminders: {
          useDefault: false,
          overrides: [
            { method: 'popup', minutes: Math.max(5, params.reminderMinutes) },
            { method: 'email', minutes: Math.max(60, params.reminderMinutes) },
          ],
        },
      }),
    }
  );
}

// --- 3. Google Tasks API ---
export interface GoogleTaskSummary {
  id: string;
  title: string;
  notes?: string;
  due?: string;
  status: 'needsAction' | 'completed';
}

export async function listGoogleTasks(accessToken: string): Promise<GoogleTaskSummary[]> {
  const data = await workspaceFetch<{ items?: GoogleTaskSummary[] }>(
    'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=true&maxResults=15',
    accessToken
  );
  return data.items ?? [];
}

export async function createGoogleTask(
  accessToken: string,
  params: { title: string; notes?: string; dueIso?: string }
): Promise<GoogleTaskSummary> {
  const payload: Record<string, string> = {
    title: params.title,
  };
  if (params.notes) payload.notes = params.notes;
  if (params.dueIso) {
    const d = new Date(params.dueIso);
    if (!Number.isNaN(d.getTime())) {
      payload.due = d.toISOString();
    }
  }
  return workspaceFetch<GoogleTaskSummary>(
    'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks',
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

// --- 4. Google Forms API ---
export async function createInterviewPrepGoogleForm(
  accessToken: string,
  params: { title: string; questions: string[] }
): Promise<{ formId: string; responderUri: string; editUrl: string }> {
  const created = await workspaceFetch<{ formId: string; responderUri?: string }>(
    'https://forms.googleapis.com/v1/forms',
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        info: {
          title: params.title,
          documentTitle: params.title,
        },
      }),
    }
  );

  const safeFormId = encodeURIComponent(created.formId.trim());
  const requests = params.questions.slice(0, 8).map((q, idx) => ({
    createItem: {
      item: {
        title: q,
        questionItem: {
          question: {
            required: false,
            textQuestion: { paragraph: true },
          },
        },
      },
      location: { index: idx },
    },
  }));

  if (requests.length > 0) {
    await workspaceFetch(
      `https://forms.googleapis.com/v1/forms/${safeFormId}:batchUpdate`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({ requests }),
      }
    );
  }

  return {
    formId: created.formId,
    responderUri: created.responderUri || `https://docs.google.com/forms/d/${safeFormId}/viewform`,
    editUrl: `https://docs.google.com/forms/d/${safeFormId}/edit`,
  };
}

// --- 5. Google Meet API ---
export async function createGoogleMeetSpace(
  accessToken: string
): Promise<{ meetingUri: string; meetingCode: string; name: string }> {
  return workspaceFetch<{ meetingUri: string; meetingCode: string; name: string }>(
    'https://meet.googleapis.com/v2/spaces',
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({}),
    }
  );
}
