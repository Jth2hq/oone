/* care of TANNER — forms
   One Google Apps Script for every form on careoftanner.com. It runs under careoftanner@gmail.com.

   · Start a project and Get in touch: each one is saved to the Sheet and sent to the inbox as a designed email.
   · Add to Orbit: saved to the Sheet as "pending" and sent to the inbox as an approval email.
     Its buttons open careoftanner.com/approve.html (not a Google page, so it works whichever Google
     accounts the phone is signed in to). Approve puts it on Orbit (the site reads approved entries live).
   · Uploads (a photo, clip or sound sent with Add to Orbit) are saved, private, in the Drive folder
     "care of TANNER — Orbit uploads" and attached to the approval email. Approve shares the file so the
     site can show it; Decline or Take it down makes it private again.
     You can change the wording of a row in the Sheet before approving, and set Status back to
     "declined" at any time to take something down (the site catches up within five minutes).

   Setup: paste this whole file into a new project at script.google.com (signed in as careoftanner@gmail.com),
   press Run once to authorise it (again after an update that needs new permissions), then Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
   The web-app link goes into index.html as FORMS. If you edit this file later, use Deploy → Manage deployments →
   edit (pencil) → Version: New version, so the link stays the same. */

const INBOX = 'careoftanner@gmail.com';
const SITE = 'https://careoftanner.com';
const LOGO = SITE + '/brand/care-of-tanner.png';
const APPROVE = SITE + '/approve.html';   /* the approval page lives on the site */
const TZ = 'America/New_York';
const BOOK = 'care of TANNER — forms';
const HOURLY_EMAILS = 40;
const UPLOADS = 'care of TANNER — Orbit uploads';
const UPLOAD_MAX = {image:12e6, video:20e6, audio:10e6};   /* bytes; the site resizes photos before sending */            /* past this many in an hour (a spam burst), rows are still saved but no email goes out */

const C = {bone:'#E8E4DC', paper:'#F4F1EB', ink:'#1C1A18', ink2:'#5E5A54', rule:'#D1CFC9', steel:'#C9CAC6', red:'#D8102F'};
const KINDS = {
  idea:      {name:'Idea',      dot:'#9479D2'},
  sensation: {name:'Sensation', dot:'#3A55C9'},
  artifact:  {name:'Artifact',  dot:'#D8102F'},
  link:      {name:'In orbit',  dot:'#453B34'}
};
const SANS = "'Helvetica Neue',Helvetica,Arial,sans-serif";      /* single quotes: these sit inside style="…" */
const MONO = "ui-monospace,'SF Mono',Menlo,Consolas,monospace";

const FORMS = {
  'contact-form': {tab:'Projects', label:'New project', lead:'New project from',
    fields:[['name','Name'], ['email','Email'], ['needs','Needs'], ['scope','Scope'], ['location','Where'], ['timing','When'], ['ballpark','Ballpark'], ['message','Message']],
    required:['name', 'email', 'message']},
  'hello-form': {tab:'Hello', label:'Hello', lead:'Hello from',
    fields:[['name','Name'], ['email','Email'], ['about','About'], ['project_type','Project type'], ['message','Message']],
    required:['name', 'email', 'message']},
  'add-form': {tab:'Orbit', label:'Add to Orbit',
    fields:[['kind','Kind'], ['title','Title'], ['text','Text'], ['url','Link'], ['name','Name'], ['email','Email']],
    required:['kind', 'title', 'text', 'name', 'email']}
};
const ORBIT_HEAD = ['ID', 'Received', 'Status', 'Kind', 'Title', 'Text', 'Link', 'Name', 'Email', 'On Orbit since', 'Token', 'File', 'File type'];
const MAX = {name:120, email:200, title:80, text:600, url:500, message:5000};


/* Run this once from the editor: it asks for permission, makes the Sheet and sends a test email. */
function setup(){
  const book = book_(), folder = uploads_();
  MailApp.sendEmail({to:INBOX, name:'care of TANNER', subject:'Forms connected — care of TANNER',
    body:'The care of TANNER forms are connected. Everything is logged in "' + BOOK + '": ' + book.getUrl(),
    htmlBody:shell_('Connected', '', block_(`<p style="margin:0 0 14px;font-family:${SANS};font-size:24px;line-height:1.2;font-weight:500;color:${C.ink}">The forms are connected.</p>` +
      `<p style="margin:0;font-family:${SANS};font-size:15px;line-height:1.5;color:${C.ink}">Every message from the site is logged in <a href="${book.getUrl()}" style="color:${C.ink}">${esc_(BOOK)}</a>, and uploads are kept in <a href="${folder.getUrl()}" style="color:${C.ink}">${esc_(UPLOADS)}</a>.</p>`))});
}


/* ── the site posts here ─────────────────────────────────────────────── */
function doPost(e){
  let d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { return json_({ok:false, error:'That didn’t send. Please try again in a moment.'}); }
  if (d.action){                                                  /* Approve / Decline from careoftanner.com/approve.html */
    try { return json_(Object.assign({ok:true}, decide(d.id, d.t, d.action))); }
    catch (err) { return json_({ok:false, error:err.message || 'That didn’t work. Try again.'}); }
  }
  if (d._honey) return json_({ok:true});                          /* a bot filled the hidden field: a quiet yes, nothing saved */
  const cfg = FORMS[d.form];
  if (!cfg) return json_({ok:false, error:'That didn’t send. Please try again in a moment.'});
  const v = clean_(d);
  const missing = cfg.required.filter(k => !v[k]);
  if (missing.length) return json_({ok:false, error:'Please fill in ' + missing.map(k => (cfg.fields.find(f => f[0] === k) || [k, k])[1].toLowerCase()).join(', ') + '.'});
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) return json_({ok:false, error:'That email address doesn’t look right.'});
  if (d.form === 'add-form' && !KINDS[v.kind]) v.kind = 'idea';
  let up = null;
  if (d.form === 'add-form' && d.file && d.file.data){
    try { up = saveUpload_(d.file, v.title); }
    catch (err) { return json_({ok:false, error:err.message || 'That file didn’t upload. Try again.'}); }
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const book = book_(), now = new Date();
    if (d.form === 'add-form'){
      const id = Utilities.getUuid().slice(0, 8), token = Utilities.getUuid().replace(/-/g, '');
      book.getSheetByName('Orbit').appendRow([id, now, 'pending', v.kind, cell_(v.title), cell_(v.text), cell_(v.url), cell_(v.name), cell_(v.email), '', token, up ? up.id : '', up ? up.kind : '']);
      if (allowEmail_()) MailApp.sendEmail(orbitEmail_(Object.assign({id:id, token:token, received:now, up:up}, v), book.getUrl()));
    } else {
      book.getSheetByName(cfg.tab).appendRow([now].concat(cfg.fields.map(f => cell_(list_(v[f[0]]).join('\n')))));
      if (allowEmail_()) MailApp.sendEmail(messageEmail_(cfg, v, now, book.getUrl()));
    }
  } catch (err) {
    console.error(err);
    return json_({ok:false, error:'That didn’t send. Please try again in a moment.'});
  } finally {
    lock.releaseLock();
  }
  return json_({ok:true});
}


/* ── the site reads approved Orbit entries here (?orbit), and the approval page reads one entry (?entry=…&t=…) ── */
function doGet(e){
  const p = (e && e.parameter) || {};
  if ('orbit' in p) return json_(approved_());
  if (p.entry) return json_(entry_(p.entry, p.t));
  if (p.review) return page_('Orbit — care of TANNER', `<p style="margin:0;font-family:${SANS};font-size:20px;line-height:1.3">Review this on <a href="${APPROVE}?id=${encodeURIComponent(p.review)}&t=${encodeURIComponent(p.t || '')}" target="_top" style="color:${C.ink}">careoftanner.com →</a></p>`);
  return HtmlService.createHtmlOutput(`<p style="font-family:${SANS};font-size:15px;padding:24px">care of TANNER forms are running.</p>`).setTitle('care of TANNER — forms');
}

/* Approve or decline one Orbit entry (from the approval page, through doPost). */
function decide(id, token, action){
  if (['approve', 'decline'].indexOf(action) < 0) throw new Error('Unknown action');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const row = findOrbit_(id, token);
    if (!row) throw new Error('This link doesn’t match a submission.');
    const sh = book_().getSheetByName('Orbit');
    sh.getRange(row.r, 3).setValue(action === 'approve' ? 'approved' : 'declined');
    if (action === 'approve') sh.getRange(row.r, 10).setValue(new Date());
    if (row.file) try {
      DriveApp.getFileById(row.file).setSharing(action === 'approve' ? DriveApp.Access.ANYONE_WITH_LINK : DriveApp.Access.PRIVATE,
                                                action === 'approve' ? DriveApp.Permission.VIEW : DriveApp.Permission.NONE);
    } catch (err) { console.error(err); }
    CacheService.getScriptCache().remove('orbit');
    return {status: action === 'approve' ? 'approved' : 'declined', title: row.title};
  } finally {
    lock.releaseLock();
  }
}


/* ── Orbit data ───────────────────────────────────────────────────────── */
function approved_(){
  const cache = CacheService.getScriptCache(), hit = cache.get('orbit');
  if (hit) return JSON.parse(hit);
  const rows = book_().getSheetByName('Orbit').getDataRange().getValues().slice(1);
  const out = rows.filter(r => String(r[2]).trim().toLowerCase() === 'approved' && r[4] && r[5]).map(r => {
    const when = r[9] instanceof Date ? r[9] : (r[1] instanceof Date ? r[1] : new Date());
    const href = /^https?:\/\//i.test(String(r[6]).trim()) ? String(r[6]).trim() : '';
    const e = {id:'v-' + r[0], cat:KINDS[r[3]] ? r[3] : 'idea', date:Utilities.formatDate(when, TZ, 'yyyy-MM-dd'), title:String(r[4]), text:String(r[5]), by:String(r[7] || '')};
    if (href) e.href = href;
    if (r[11]) { e.file = String(r[11]); e.ftype = String(r[12] || ''); }
    return e;
  }).sort((a, b) => b.date.localeCompare(a.date));
  cache.put('orbit', JSON.stringify(out), 300);
  return out;
}

function findOrbit_(id, token){
  if (!id || !token) return null;
  const rows = book_().getSheetByName('Orbit').getDataRange().getValues();
  for (let i = 1; i < rows.length; i++){
    const r = rows[i];
    if (String(r[0]) === String(id) && String(r[10]) === String(token))
      return {r:i + 1, id:r[0], received:r[1], status:String(r[2]).trim().toLowerCase() || 'pending', kind:KINDS[r[3]] ? r[3] : 'idea',
              title:String(r[4]), text:String(r[5]), url:String(r[6] || ''), name:String(r[7] || ''), email:String(r[8] || ''),
              file:String(r[11] || ''), ftype:String(r[12] || '')};
  }
  return null;
}


/* ── one entry for the approval page ──────────────────────────────────── */
function entry_(id, token){
  const row = findOrbit_(id, token);
  if (!row) return {ok:false, error:'This link doesn’t match a submission.'};
  const entry = {kind:row.kind, title:row.title, text:row.text, url:row.url, name:row.name, email:row.email, received:fmt_(row.received), status:row.status};
  if (row.file) try {
    const f = DriveApp.getFileById(row.file), m = {type:row.ftype, name:f.getName(), size:f.getSize(), preview:''};
    if (row.ftype === 'image' && f.getSize() < 3e6) m.preview = 'data:' + f.getMimeType() + ';base64,' + Utilities.base64Encode(f.getBlob().getBytes());
    else { const t = f.getThumbnail(); if (t) m.preview = 'data:image/png;base64,' + Utilities.base64Encode(t.getBytes()); }
    entry.media = m;
  } catch (err) { entry.media = {type:row.ftype, name:'', size:0, preview:''}; }
  return {ok:true, entry:entry};
}

function page_(title, inner){
  const css = `*{box-sizing:border-box}body{margin:0;background:${C.bone};color:${C.ink};font-family:${SANS};font-size:16px;line-height:1.5;-webkit-font-smoothing:antialiased}
    .w{max-width:560px;margin:0 auto;padding:clamp(12px,4vw,28px)}
    .card{background:${C.paper};border:1px solid ${C.steel};border-radius:18px;padding:clamp(20px,5vw,32px)}
    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding-bottom:20px;border-bottom:1px solid ${C.rule};margin-bottom:22px}
    .top img{width:116px;height:auto;display:block}
    .m{font-family:${MONO};font-size:12px;line-height:1.5;letter-spacing:.06em;text-transform:uppercase;color:${C.ink2};margin:0 0 14px}
    .m.by{text-transform:none;letter-spacing:.02em;margin:14px 0 24px}
    #act{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
    .b{font-family:${SANS};font-size:16px;line-height:1;font-weight:500;color:${C.ink};background:none;border:1px solid ${C.ink};border-radius:999px;padding:14px 20px;cursor:pointer}
    .q{font-family:${MONO};font-size:12px;line-height:1;letter-spacing:.06em;text-transform:uppercase;color:${C.ink2};background:none;border:0;border-bottom:1px solid ${C.rule};padding:6px 0;cursor:pointer}
    .b:disabled,.q:disabled{opacity:.5;cursor:default}
    #done{text-transform:none;letter-spacing:.02em;font-size:14px;color:${C.ink}}#done a{color:${C.ink}}
    [hidden]{display:none!important}`;
  const html = `<!doctype html><html><head><base target="_top"><style>${css}</style></head><body><div class="w"><div class="card">` +
    `<div class="top"><img src="${LOGO}" alt="care of TANNER"><span class="m" style="margin:0;text-align:right">Orbit<br>submission</span></div>` +
    inner + `</div></div></body></html>`;
  return HtmlService.createHtmlOutput(html).setTitle(title).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}


/* ── emails ──────────────────────────────────────────────────────────── */
function messageEmail_(cfg, v, when, sheetUrl){
  const first = String(v.name).split(/\s+/)[0];
  const rows = cfg.fields.filter(f => ['name', 'email', 'message'].indexOf(f[0]) < 0 && list_(v[f[0]]).length);
  const table = rows.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">` +
    rows.map(f => `<tr><td valign="top" style="width:112px;padding:12px 12px 12px 0;border-top:1px solid ${C.rule};font-family:${MONO};font-size:11px;line-height:1.6;letter-spacing:.06em;text-transform:uppercase;color:${C.ink2}">${esc_(f[1])}</td>` +
      `<td valign="top" style="padding:11px 0;border-top:1px solid ${C.rule};font-family:${SANS};font-size:15px;line-height:1.5;color:${C.ink}">${list_(v[f[0]]).map(x => valueHtml_(f[0], x)).join('<br>')}</td></tr>`).join('') +
    `</table>` : '';
  const message = `<p style="margin:${rows.length ? '28px' : '0'} 0 10px;font-family:${MONO};font-size:11px;line-height:1.6;letter-spacing:.06em;text-transform:uppercase;color:${C.ink2}">${cfg.tab === 'Projects' ? 'Tell me about it' : 'Message'}</p>` +
    `<div style="font-family:${SANS};font-size:16px;line-height:1.6;color:${C.ink}">${paras_(v.message)}</div>`;
  const head = `<p style="margin:0 0 4px;font-family:${SANS};font-size:26px;line-height:1.15;font-weight:500;color:${C.ink}">${esc_(v.name)}</p>` +
    `<p style="margin:0 0 24px;font-family:${MONO};font-size:13px;line-height:1.5;color:${C.ink2}"><a href="mailto:${esc_(v.email)}" style="color:${C.ink2};text-decoration:none">${esc_(v.email)}</a></p>`;
  const reply = button_('mailto:' + encodeURIComponent(v.email) + '?subject=' + encodeURIComponent('Re: ' + cfg.label + ' — care of TANNER'), 'Reply to ' + first);
  const plain = [cfg.lead + ' ' + v.name + ' <' + v.email + '>', ''].concat(rows.map(f => f[1] + ': ' + list_(v[f[0]]).join('; ')), ['', v.message, '', 'Logged in ' + BOOK + ': ' + sheetUrl]).join('\n');
  return {to:INBOX, replyTo:v.email, name:'care of TANNER', subject:cfg.lead + ' ' + v.name + ' — care of TANNER', body:plain,
    htmlBody:shell_(cfg.label, fmt_(when), block_(head + table + message) + block_(reply, true), sheetUrl)};
}

function orbitEmail_(o, sheetUrl){
  const q = 'id=' + o.id + '&t=' + o.token;
  const yes = APPROVE + '?' + q + '&do=approve', no = APPROVE + '?' + q + '&do=decline';
  const head = `<p style="margin:0 0 6px;font-family:${SANS};font-size:26px;line-height:1.15;font-weight:500;color:${C.ink}">Put this on Orbit?</p>` +
    `<p style="margin:0 0 22px;font-family:${MONO};font-size:13px;line-height:1.5;color:${C.ink2}">From ${esc_(o.name)} · <a href="mailto:${esc_(o.email)}" style="color:${C.ink2};text-decoration:none">${esc_(o.email)}</a></p>`;
  const actions = `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="padding:0 18px 0 0">${button_(yes, 'Approve')}</td>` +
    `<td><a href="${no}" style="font-family:${MONO};font-size:12px;line-height:1;letter-spacing:.06em;text-transform:uppercase;color:${C.ink2};text-decoration:none;border-bottom:1px solid ${C.rule};padding-bottom:4px">Decline</a></td></tr></table>` +
    (o.up && o.up.kind !== 'image' ? `<p style="margin:0 0 18px;font-family:${MONO};font-size:12px;line-height:1.5;color:${C.ink}">Attached: ${esc_(o.up.name)} · ${(o.up.size / 1e6).toFixed(1)} MB — play it here before you approve.</p>` : '') +
    `<p style="margin:20px 0 0;font-family:${SANS};font-size:13px;line-height:1.55;color:${C.ink2}">Nothing goes up until you approve. To change the wording first, edit its row in the <a href="${sheetUrl}" style="color:${C.ink2}">Sheet</a>.</p>`;
  const plain = ['Put this on Orbit?', '', KINDS[o.kind].name + ': ' + o.title, o.text, o.url || '', '', 'From ' + o.name + ' <' + o.email + '>', '', 'Approve: ' + yes, 'Decline: ' + no].join('\n');
  const msg = {to:INBOX, replyTo:o.email, name:'care of TANNER', subject:'Add to Orbit? “' + o.title + '” — care of TANNER', body:plain,
    htmlBody:shell_('Orbit — waiting', fmt_(o.received), block_(head + tile_(Object.assign({img: o.up && o.up.kind === 'image' ? 'cid:upload' : ''}, o))) + block_(actions, true), sheetUrl)};
  if (o.up && o.up.kind === 'image') msg.inlineImages = {upload:o.up.blob};
  else if (o.up) msg.attachments = [o.up.blob];
  return msg;
}

/* the entry as it will look on Orbit: paper, 1px ink, the category dot */
function tile_(o){
  const k = KINDS[o.kind] || KINDS.idea;
  const link = o.url ? `<p style="margin:14px 0 0;font-family:${MONO};font-size:12px;line-height:1.4;word-break:break-all"><a href="${esc_(o.url)}" style="color:${C.ink}">${esc_(String(o.url).replace(/^https?:\/\/(www\.)?/i, ''))} ↗</a></p>` : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;background:${C.paper};border:1px solid ${C.ink};border-radius:14px">` +
    (o.img ? `<tr><td style="padding:0"><img src="${o.img}" alt="" width="100%" style="display:block;width:100%;height:auto;border-radius:13px 13px 0 0;border:0"></td></tr>` : '') +
    `<tr><td style="padding:18px 20px 20px">` +
    `<p style="margin:0 0 14px;font-family:${MONO};font-size:11px;line-height:1;letter-spacing:.06em;text-transform:uppercase;color:${C.ink2}"><span style="display:inline-block;width:8px;height:8px;border-radius:8px;background:${k.dot};vertical-align:0;margin-right:7px"></span>${k.name}</p>` +
    `<p style="margin:0 0 8px;font-family:${SANS};font-size:21px;line-height:1.2;font-weight:600;color:${C.ink}">${esc_(o.title)}</p>` +
    `<div style="font-family:${SANS};font-size:15px;line-height:1.55;color:${C.ink}">${paras_(o.text)}</div>${link}</td></tr></table>`;
}

function button_(href, label){
  return `<a href="${href}" style="display:inline-block;font-family:${SANS};font-size:15px;line-height:1;font-weight:500;color:${C.ink};text-decoration:none;border:1px solid ${C.ink};border-radius:999px;padding:13px 22px;white-space:nowrap">${esc_(label)} &rarr;</a>`;
}

function block_(inner, last){
  return `<tr><td style="padding:${last ? '28px 28px 30px' : '26px 28px 0'}">${inner}</td></tr>`;
}

function shell_(label, when, rows, sheetUrl){
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>` +
    `<body style="margin:0;padding:0;background:${C.bone}">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bone}"><tr><td align="center" style="padding:24px 12px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${C.paper};border:1px solid ${C.steel};border-radius:18px;border-collapse:separate">` +
    `<tr><td style="padding:26px 28px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>` +
      `<td valign="top" style="padding-bottom:20px;border-bottom:1px solid ${C.rule}"><img src="${LOGO}" width="116" alt="care of TANNER" style="display:block;width:116px;height:auto;border:0"></td>` +
      `<td valign="top" align="right" style="padding-bottom:20px;border-bottom:1px solid ${C.rule};font-family:${MONO};font-size:11px;line-height:1.6;letter-spacing:.06em;text-transform:uppercase;color:${C.ink2}">${esc_(label)}${when ? '<br>' + esc_(when) : ''}</td>` +
    `</tr></table></td></tr>` + rows + `</table>` +
    (sheetUrl ? `<p style="margin:16px 0 0;font-family:${MONO};font-size:11px;line-height:1.6;letter-spacing:.04em;color:${C.ink2}">Sent from careoftanner.com · logged in <a href="${sheetUrl}" style="color:${C.ink2}">the Sheet</a></p>` : '') +
    `</td></tr></table></body></html>`;
}


/* ── helpers ─────────────────────────────────────────────────────────── */
function book_(){
  const props = PropertiesService.getScriptProperties();
  let book = null;
  const id = props.getProperty('SHEET_ID');
  if (id) try { book = SpreadsheetApp.openById(id); } catch (err) { book = null; }
  if (!book){
    book = SpreadsheetApp.create(BOOK);
    props.setProperty('SHEET_ID', book.getId());
  }
  const tabs = [['Projects', ['Received'].concat(FORMS['contact-form'].fields.map(f => f[1]))],
                ['Hello', ['Received'].concat(FORMS['hello-form'].fields.map(f => f[1]))],
                ['Orbit', ORBIT_HEAD]];
  tabs.forEach(([name, head]) => {
    if (book.getSheetByName(name)) return;
    const sh = book.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
    if (name === 'Orbit')
      sh.getRange(2, 3, 999, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['pending', 'approved', 'declined'], true).build());
  });
  const orb = book.getSheetByName('Orbit');   /* sheets made before uploads get the two new columns */
  if (String(orb.getRange(1, 12).getValue()) !== 'File') orb.getRange(1, 12, 1, 2).setValues([['File', 'File type']]).setFontWeight('bold');
  const blank = book.getSheetByName('Sheet1');
  if (blank && book.getSheets().length > 1) book.deleteSheet(blank);
  return book;
}

function uploads_(){
  const props = PropertiesService.getScriptProperties(), id = props.getProperty('UPLOADS_ID');
  if (id) try { return DriveApp.getFolderById(id); } catch (err) {}
  const folder = DriveApp.createFolder(UPLOADS);
  props.setProperty('UPLOADS_ID', folder.getId());
  return folder;
}

/* a visitor's photo, clip or sound: saved private; shared only when approved */
function saveUpload_(f, title){
  const type = String(f.type || ''), kind = (type.match(/^(image|video|audio)\//) || [])[1];
  if (!kind) throw new Error('That file isn’t a photo, clip or sound.');
  const bytes = Utilities.base64Decode(String(f.data));
  if (bytes.length > UPLOAD_MAX[kind]) throw new Error(kind === 'video' ? 'Clips can be up to 20 MB — try a shorter one.' : kind === 'audio' ? 'Sounds can be up to 10 MB.' : 'That photo is too big.');
  const ext = ((String(f.name || '').match(/\.(\w{2,5})$/) || [])[1] || type.split('/')[1] || 'bin').toLowerCase();
  const name = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HHmm') + ' — ' + String(title || 'upload').replace(/[\\/:*?"<>|]/g, '').slice(0, 60) + '.' + ext;
  const blob = Utilities.newBlob(bytes, type, name);
  const file = uploads_().createFile(blob);
  return {id:file.getId(), kind:kind, name:name, size:bytes.length, blob:blob};
}

function clean_(d){
  const v = {};
  Object.keys(d).forEach(k => {
    if (k.charAt(0) === '_' || k === 'form' || k === 'file') return;
    const cap = MAX[k] || 500;
    const one = x => String(x == null ? '' : x).replace(/\r\n?/g, '\n').trim().slice(0, cap);
    v[k] = Array.isArray(d[k]) ? d[k].map(one).filter(Boolean) : one(d[k]);
  });
  if (v.url && !/^https?:\/\//i.test(v.url)) v.url = /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(v.url) ? 'https://' + v.url : '';
  return v;
}

function list_(x){ return Array.isArray(x) ? x : (x ? [x] : []); }

/* a value that starts like a formula is stored as plain text */
function cell_(x){ x = String(x == null ? '' : x); return /^[=+\-@]/.test(x) ? "'" + x : x; }

function allowEmail_(){
  const cache = CacheService.getScriptCache(), key = 'sent-' + Utilities.formatDate(new Date(), TZ, 'yyyyMMddHH');
  const n = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(n), 3600);
  return n <= HOURLY_EMAILS;
}

function valueHtml_(key, x){
  const m = key === 'needs' || key === 'project_type' ? String(x).match(/^([234]D|Not sure yet)\s*·?\s*(.*)$/) : null;
  if (m && m[2]) return `<span style="font-family:${MONO};font-size:11px;line-height:1;letter-spacing:.06em;color:${C.ink2}">${esc_(m[1])}</span>&nbsp;&nbsp;${esc_(m[2])}`;
  return esc_(x);
}

function paras_(t){
  return String(t || '').split(/\n{2,}/).map(p => `<p style="margin:0 0 12px">${esc_(p).replace(/\n/g, '<br>')}</p>`).join('').replace(/margin:0 0 12px">((?:(?!<p).)*)<\/p>$/, 'margin:0">$1</p>');
}

function fmt_(d){ return d instanceof Date ? Utilities.formatDate(d, TZ, "MMM d · h:mm a") : ''; }

function esc_(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c])); }

function json_(x){ return ContentService.createTextOutput(JSON.stringify(x)).setMimeType(ContentService.MimeType.JSON); }
