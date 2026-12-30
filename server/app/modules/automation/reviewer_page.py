"""A local, code-scoped review screen for the alternate reviewer."""
from fastapi.responses import HTMLResponse


def reviewer_page():
    return HTMLResponse("""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lumi workflow review</title>
<style>
body{font:1rem system-ui;color:#17282b;background:#f2f7f6;margin:0}main{max-width:39rem;margin:3rem auto;padding:1.5rem;background:white;border:1px solid #d2e1df;border-radius:12px}
form,label{display:grid;gap:.55rem}form{gap:1rem}input,button{font:inherit;padding:.6rem;border:1px solid #6c8b87;border-radius:6px}button{color:white;background:#126453}pre{white-space:pre-wrap;overflow-wrap:anywhere}
</style></head>
<body><main><h1>Review a Lumi workflow</h1>
<form id="review"><label>Run ID <input name="run_id" required maxlength="36" autocomplete="off"></label>
<label>Review code <input name="code" required maxlength="32" autocomplete="off"></label>
<button type="submit">Load proposed changes</button></form>
<p id="status" role="status"></p><pre id="preview"></pre>
<div id="actions" hidden><button id="approve">Approve run</button> <button id="deny">Decline run</button></div>
</main><script>
const form = document.querySelector('#review');
const status = document.querySelector('#status');
const preview = document.querySelector('#preview');
const actions = document.querySelector('#actions');
let reviewed;
async function request(path, body) {
  const response = await fetch('/api/v1/workflow-review/' + path, {method:'POST',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Review could not be completed.');
  return data;
}
form.addEventListener('input', () => { actions.hidden = true; preview.textContent = ''; reviewed = undefined; });
form.addEventListener('submit', async event => {
  event.preventDefault();
  actions.hidden = true;
  preview.textContent = '';
  reviewed = undefined;
  const values = Object.fromEntries(new FormData(form));
  try {
    const data = await request('preview', values);
    reviewed = values;
    preview.textContent = [...(data.tasks || []).map(title => 'Task: ' + title),
      ...(data.emails || []).map(draft => 'Email: ' + (draft.recipient || 'Desktop draft') + '\\n' + draft.subject + '\\n' + draft.body)].join('\\n\\n');
    status.textContent = 'Ready to review. Expires ' + new Date(data.expires_at).toLocaleString() + '.';
    actions.hidden = false;
  } catch (error) { status.textContent = error.message; }
});
async function decide(decision) {
  if (!reviewed) return;
  actions.hidden = true;
  try {
    const data = await request('decide', {...reviewed, decision});
    status.textContent = 'Workflow run: ' + data.status;
    preview.textContent = '';
    reviewed = undefined;
    form.reset();
  } catch (error) { status.textContent = error.message; actions.hidden = false; }
}
document.querySelector('#approve').onclick = () => decide('approve');
document.querySelector('#deny').onclick = () => decide('deny');
</script></body></html>""", headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"})
