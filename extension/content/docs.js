// Runs on the Documentum viewer (docmwebtop.itgi.co.in). Reports the sections on the page to the
// background; if an auto-fill run is waiting, downloads the requested sections and sends them back.
// Every step is reported to the panel log (via the background) so problems can be diagnosed.
const diag = text => {
  console.log('[ITGI viewer]', text);
  try { chrome.runtime.sendMessage({ type: 'docsDiag', text }).catch(() => {}); } catch (_) { /* extension reloaded */ }
};

(async () => {
  diag(`viewer page loaded: "${document.title.slice(0, 110)}" (${location.pathname}, ${window.top === window ? 'top window' : 'frame'})`);
  // The title may be set a moment after load — give it up to 5 s.
  for (let i = 0; i < 25 && !/Claim Documents and Images View/i.test(document.title); i++) await new Promise(r => setTimeout(r, 200));
  if (!/Claim Documents and Images View/i.test(document.title)) { diag('not the claim documents page — ignored'); return; }
  // Title: "Claim Documents and Images View :- Claim Number:- X / Job Number:- Y". Y is sometimes the claim number too.
  const jm = document.title.match(/Job\s*Number\s*:?-?\s*([\w-]+)/i);
  const cm = document.title.match(/Claim\s*Number\s*:?-?\s*([\w-]+)/i);
  const jobId = jm ? jm[1] : null;
  const claimId = cm ? cm[1] : null;
  diag(`viewer title: claim ${claimId || '?'} / job ${jobId || '?'}`);

  // Walk the page in order: a <span class="defaultLabelStyle"> heading starts a section;
  // images / PDF links that follow belong to it.
  const sections = [];
  let cur = null;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  for (let n = walker.currentNode; n; n = walker.nextNode()) {
    if (n.matches('span.defaultLabelStyle')) {
      const name = n.textContent.replace(/\s+/g, ' ').trim().toUpperCase();
      if (name && name !== 'DOCUMENT VIEW' && name !== 'IMAGE VIEW' && !name.startsWith('TO CLOSE THIS WINDOW')) {
        cur = { name, files: [] };
        sections.push(cur);
      }
      continue;
    }
    if (!cur) continue;
    if (n.tagName === 'IMG' && /\/documentum\/temp\//.test(n.src)) {
      if (!n.closest('a[href]') || !/\.(pdf|xlsx?)$/i.test(n.closest('a').href)) cur.files.push({ url: n.src });
    } else if (n.tagName === 'A' && /\/documentum\/temp\/.+\.pdf$/i.test(n.href)) {
      cur.files.push({ url: n.href });
    }
  }
  for (const s of sections) s.files = [...new Map(s.files.map(f => [f.url, f])).values()];
  diag(`found ${sections.length} section(s): ${sections.map(s => `${s.name} (${s.files.length})`).join(', ') || 'none'}`);

  const reply = await chrome.runtime.sendMessage({
    type: 'docsPage',
    jobId,
    claimId,
    sections: sections.map(s => ({ name: s.name, count: s.files.length })),
  });
  const want = new Set((reply && reply.want) || []);
  if (!want.size) { diag('no auto-fill run is waiting for this job — nothing downloaded'); return; }

  const files = [];
  const errors = [];
  for (const s of sections.filter(s => want.has(s.name))) {
    for (const f of s.files) {
      diag(`downloading ${s.name} file ${s.files.indexOf(f) + 1}/${s.files.length}…`);
      try {
        const r = await fetch(f.url, { credentials: 'include' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        let blob = await r.blob();
        let mime = blob.type && blob.type !== 'application/octet-stream'
          ? blob.type
          : (/\.pdf$/i.test(f.url) ? 'application/pdf' : /\.png$/i.test(f.url) ? 'image/png' : 'image/jpeg');
        if (mime.startsWith('image/')) {
          // Handwritten claim-form pages need detail; licence images are printed and stay small.
          const hand = /CLAIM FORM/.test(s.name);
          try { blob = await shrink(blob, hand ? 3000 : 1600, hand ? 0.92 : 0.85); mime = blob.type || mime; } catch (_) { /* send original */ }
        }
        files.push({ section: s.name, mime, data: await toBase64(blob) });
      } catch (e) {
        errors.push(`Could not download a ${s.name} file: ${e.message}`);
      }
    }
  }
  diag(`sending ${files.length} file(s) (${Math.round(files.reduce((n, f) => n + f.data.length, 0) / 1024)} KB as text)${errors.length ? `, ${errors.length} error(s)` : ''}`);
  await chrome.runtime.sendMessage({ type: 'docsFiles', jobId, files, errors });

  // Longest side ≤ MAX px as JPEG: 1600 px / 85% is plenty for printed text; handwriting gets 3000 px / 92%
  // (at 1600 px a full handwritten page lost too much detail and the accident description came back empty).
  async function shrink(blob, MAX, quality) {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    if (scale === 1 && blob.size < 400 * 1024) { bmp.close(); return blob; }
    const w = Math.round(bmp.width * scale), hgt = Math.round(bmp.height * scale);
    const canvas = new OffscreenCanvas(w, hgt);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, hgt);
    ctx.drawImage(bmp, 0, 0, w, hgt);
    bmp.close();
    const out = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return out.size < blob.size ? out : blob;
  }

  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).split(',')[1]);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }
})().catch(e => diag(`ERROR on viewer page: ${e && e.message ? e.message : e}`));
