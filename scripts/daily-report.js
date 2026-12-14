/* Site Sign-In: end-of-day attendance report.
   Run by .github/workflows/daily-report.yml. Reads the day's sign-ins from Firestore, makes one PDF per project and
   sends each PDF to a Power Automate flow, which saves it in the OKEE SharePoint folder "Daily Sign Ins" (General/HEL16/Safety Reports/Daily Sign Ins).
   This repository and its job logs are public: the logs hold counts only, never names or email addresses. */
process.env.TZ = 'Europe/London';
const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');
const PDFLib = require('pdf-lib');
const R = require('./report-pdf.js');

const pad2 = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const need = n => { if (!process.env[n]) throw new Error('The ' + n + ' secret is missing. See README > Daily report to SharePoint.'); return process.env[n]; };

// One report day: reads that day's sign-ins, makes one PDF per project and posts them to SharePoint.
// skip = projects already saved for that day (so a retry never re-posts a file that is already there).
async function reportDay(db, date, opts) {
  const { manual, rerun, now, skip } = opts;
  const [attSnap, sigSnap, cfgSnap, rosSnap, repSnap] = await Promise.all([
    db.collection('si_attendance').where('date', '==', date).get(),
    db.collection('si_sigs').where('date', '==', date).get(),
    db.collection('si_config').doc('projects').get(),
    db.collection('si_roster').get(),
    db.collection('si_config').doc('report').get()
  ]);
  // REPORT_PROJECTS (set in the workflow) lists the projects sent to the main flow SHAREPOINT_FLOW_URL (HEL16 folder), e.g. 'HEL16'; blank means all projects.
  // A project with its own flow secret SHAREPOINT_FLOW_URL_<PROJECT> (e.g. SHAREPOINT_FLOW_URL_HEL17) goes to that flow instead, which saves it in that project's folder.
  const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const only = (process.env.REPORT_PROJECTS || '').split(',').map(norm).filter(Boolean);
  const ownUrl = r => process.env['SHAREPOINT_FLOW_URL_' + norm(r.projectName)] || process.env['SHAREPOINT_FLOW_URL_' + norm(r.project)] || '';
  const wanted = r => !!ownUrl(r) || !only.length || only.includes(norm(r.projectName)) || only.includes(norm(r.project));
  const allRows = attSnap.docs.map(d => ({ ...d.data(), _id: d.id }));
  const skipped = [...new Set(allRows.filter(r => !wanted(r)).map(r => r.projectName || r.project || 'unknown'))];
  if (skipped.length) console.log(date + ': not sent (no SharePoint folder set up for it): ' + skipped.join(', '));
  const rows = allRows.filter(wanted);
  const sigs = {}; sigSnap.docs.forEach(d => { sigs[d.id] = d.data().sig; });
  const people = new Map(); rosSnap.docs.forEach(d => (d.data().people || []).forEach(p => people.set(d.id + '|' + p.id, p)));
  const sortBy = repSnap.exists ? repSnap.data().sort : 'time';
  if (!rows.length) { console.log(date + ': nobody signed in. No report sent.'); return { sent: [], failed: 0 }; }

  // one PDF per project, in the order set up in the app
  const order = ((cfgSnap.exists && cfgSnap.data().list) || []).map(p => p.id);
  const byProj = new Map();
  rows.forEach(r => { const k = r.project || 'unknown'; if (!byProj.has(k)) byProj.set(k, { id: k, name: r.projectName || k, rows: [] }); byProj.get(k).rows.push(r); });
  const projects = [...byProj.values()].sort((a, b) => (order.indexOf(a.id) < 0 ? 99 : order.indexOf(a.id)) - (order.indexOf(b.id) < 0 ? 99 : order.indexOf(b.id)) || a.name.localeCompare(b.name));
  // roster people with no sign-in on any project that day (uses every project's sign-ins, including ones not sent)
  const seen = new Set(allRows.map(r => r.companyId + '|' + r.personId));
  const absent = rosSnap.docs.map(d => ({ id: d.id, order: d.data().order || 999, name: d.data().name || d.id,
    people: (d.data().people || []).filter(x => !seen.has(d.id + '|' + x.id)).map(x => ({ name: ((x.f || '') + ' ' + (x.l || '')).replace(/\s+/g, ' ').trim(), r: x.r || '', num: x.n ? String(x.n) : '' })).sort((a, b) => a.name.localeCompare(b.name)) }))
    .filter(g => g.people.length).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  let logo = null; try { logo = fs.readFileSync(path.join(__dirname, '..', 'icons', 'logo.png')); } catch (e) { /* the PDF works without it */ }
  const created = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
  const files = [];
  for (const p of projects) {
    if (skip.includes(p.id)) { console.log(date + ' ' + p.name + ': already saved earlier, skipped.'); continue; }
    let teams = null;
    try { const a = await db.collection('si_config').doc('alloc-' + p.id + '-' + date).get(); if (a.exists && Array.isArray(a.data().groups) && a.data().groups.length) teams = a.data().groups; } catch (e) { /* the report works without teams */ }
    const pdf = await R.makePdf(PDFLib, { rows: p.rows, sigs, projectName: p.name, date, logo, created, people, sortBy, teams, absent });
    // a manual re-run of a single day adds the time to the name, because SharePoint will not overwrite a file that is already there
    const filename = 'site-attendance-' + p.name.replace(/[^A-Za-z0-9_-]+/g, '-') + '-' + date + (rerun ? '-rerun-' + created.replace(':', '') : '') + '.pdf';
    files.push({ filename, id: p.id, project: p.name, content: Buffer.from(pdf), url: ownUrl(p.rows[0]) });
    const open = p.rows.filter(r => !r.timeOut).length;
    console.log('Report ' + date + ' ' + p.name + ': ' + p.rows.length + ' signed in, ' + open + ' with no time out.');
  }

  // post each PDF to the Power Automate flow (the web address is a secret: it works like a password)
  const mainUrl = files.some(f => !f.url) ? need('SHAREPOINT_FLOW_URL') : '';
  const sent = []; let failed = 0;
  for (const f of files) {
    let ok = false, status = 0;
    for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
      try {
        const res = await fetch(f.url || mainUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: 'Daily Sign Ins', fileName: f.filename, contentBase64: f.content.toString('base64'), project: f.project, date }) });
        status = res.status; ok = res.ok;
      } catch (e) { status = 0; }
      if (!ok && attempt < 3) await new Promise(r => setTimeout(r, 5000 * attempt));
    }
    if (ok) sent.push(f.id); else { failed++; console.log('Upload of ' + date + ' ' + f.project + ' failed (HTTP ' + status + ').'); }
  }
  console.log(date + ': sent ' + sent.length + ' of ' + files.length + ' PDFs to SharePoint.');
  return { sent, failed };
}

const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return iso(d); };

async function main() {
  const manual = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const now = new Date();
  const today = iso(now);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hour12: false }).format(now)) % 24;
  const from = Number(process.env.REPORT_HOUR || 21);
  const maxCatchUp = Number(process.env.CATCH_UP_DAYS || 14);

  // Which days to send.
  // Scheduled run: every day not yet sent, up to the last finished day (today once it is past REPORT_HOUR, otherwise yesterday).
  //   GitHub often starts scheduled runs hours late (on 04-13/12/2026 the 21:00 runs started the next morning), so a late run still sends the missed day(s).
  // Manual run: REPORT_DATE blank = today (re-run, file name gets the time); one date = that day (re-run);
  //   a range "2026-11-21..2026-12-02" = backfill those days with normal file names, skipping days and projects already saved.
  const asked = (process.env.REPORT_DATE || '').trim();
  let days = [], rerun = false;
  if (manual && asked.includes('..')) {
    const [a, b] = asked.split('..').map(x => x.trim());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b) || a > b) throw new Error('A range must look like 2026-11-21..2026-12-02');
    for (let d = a; d <= b && days.length < 62; d = addDays(d, 1)) days.push(d);
  } else if (manual) {
    if (asked && !/^\d{4}-\d{2}-\d{2}$/.test(asked)) throw new Error('REPORT_DATE must look like 2026-11-05');
    days = [asked || today]; rerun = true;
  }

  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(need('FIREBASE_SERVICE_ACCOUNT'))) });
  const db = admin.firestore();
  const sentRef = db.collection('si_config').doc('reportSent');
  const state = await sentRef.get();
  const last = state.exists ? (state.data().date || '') : '';
  const done = (state.exists && state.data().done) || {}; // { '2026-12-04': ['hel16', ...] } projects saved per day (recent days only)

  if (!manual) {
    const upTo = hour >= from ? today : addDays(today, -1);
    let start = last ? addDays(last, 1) : upTo;
    const earliest = addDays(upTo, -(maxCatchUp - 1));
    if (start < earliest) { console.log('More than ' + maxCatchUp + ' days missed; starting from ' + earliest + '. Older days can be sent with a manual range run.'); start = earliest; }
    for (let d = start; d <= upTo; d = addDays(d, 1)) days.push(d);
    if (!days.length) { console.log('Up to date: last report day sent was ' + last + '. Nothing to do.'); return; }
    console.log('Days to send: ' + days.join(', ') + (last ? ' (last sent ' + last + ')' : ''));
  }

  let failedDays = 0;
  for (const date of days) {
    const skip = rerun ? [] : (done[date] || []);
    const r = await reportDay(db, date, { manual, rerun, now, skip });
    if (rerun) { if (r.failed) failedDays++; continue; }
    if (r.sent.length) done[date] = [...new Set([...(done[date] || []), ...r.sent])];
    if (r.failed) { failedDays++; if (!manual) break; continue; } // scheduled: stop here so the next run retries this day first
    // keep only the last 40 days of per-project records; a scheduled run also moves the 'last sent' day on
    const keep = {}; Object.keys(done).filter(k => k >= addDays(today, -40)).forEach(k => { keep[k] = done[k]; });
    const upd = { at: Date.now(), done: keep }; if (!manual) upd.date = date;
    await sentRef.set(upd, { merge: true });
  }
  if (failedDays) process.exitCode = 1; // shows the run as failed so it gets noticed
}
main().catch(e => { console.error('Daily report failed: ' + String(e.message).replace(/[\w.+-]+@[\w.-]+/g, '(address)')); process.exit(1); });
