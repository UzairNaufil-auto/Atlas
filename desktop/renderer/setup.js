'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const wizard = $('wizard');
  const steps = [...wizard.querySelectorAll('[data-step]')];
  let at = 0;
  let info = null;

  const values = () => Object.fromEntries(new FormData(wizard));
  const option = (value, text) => Object.assign(document.createElement('option'), { value, textContent: text ?? value });
  // A real list box, because the suggestion popup of an input does not scroll reliably.
  let models = [];
  function showModels(filter = '') {
    const found = models.filter((m) => m.toLowerCase().includes(filter.trim().toLowerCase()));
    $('models').replaceChildren(...found.map((m) => option(m)));
    $('models').value = $('model').value; // highlights the current one, if listed
    $('models').hidden = !models.length;
  }
  const chosen = () => info.providers.find((p) => p.id === $('provider').value);

  function show(step) {
    at = step;
    steps.forEach((s, i) => (s.hidden = i !== at));
    $('count').textContent = `Step ${at + 1} of ${steps.length}`;
    $('back').hidden = at === 0;
    $('next').textContent = at === steps.length - 1 ? 'START ATLAS' : 'NEXT';
    $('error').textContent = '';
    steps[at].querySelector('input, select')?.focus();
  }

  function providerChanged(keepModel) {
    const p = chosen();
    $('help').textContent = p.help + (p.hasKey ? '. A key is already saved; leave the box empty to keep it.' : '');
    $('urlRow').hidden = p.id !== 'custom';
    if (!keepModel) $('model').value = p.model;
    models = [];
    showModels();
    $('result').textContent = '';
  }

  // What must be filled in before leaving the model step.
  function missing() {
    const v = values();
    if (v.provider === 'custom' && !v.baseURL.trim()) return 'Enter the server address.';
    if (!v.key.trim() && !chosen().hasKey) return 'Enter your API key.';
    if (!v.model.trim()) return 'Enter a model name.';
    return '';
  }

  async function ask(button, call, done) {
    button.disabled = true;
    $('result').textContent = 'Working…';
    const result = await call(values());
    button.disabled = false;
    $('result').textContent = result.error ?? done(result);
  }

  $('provider').addEventListener('change', () => providerChanged(false));
  $('test').addEventListener('click', () => ask($('test'), window.atlas.setupTest, () => 'The key and model work.'));
  $('load').addEventListener('click', () =>
    ask($('load'), window.atlas.setupModels, (result) => {
      models = result.models;
      showModels();
      return `${models.length} models found. Click one in the list, or type in the Model box to narrow it.`;
    })
  );
  $('model').addEventListener('input', () => showModels($('model').value));
  $('models').addEventListener('change', () => ($('model').value = $('models').value));
  $('choose').addEventListener('click', async () => {
    const result = await window.atlas.setupFolder();
    if (result.error) $('error').textContent = result.error;
    else $('folder').textContent = result.workspace;
  });
  $('back').addEventListener('click', () => show(at - 1));
  $('cancel').addEventListener('click', () => window.atlas.setupCancel());

  wizard.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (at === 1 && missing()) return ($('error').textContent = missing());
    if (at < steps.length - 1) return show(at + 1);
    $('next').disabled = true;
    const result = await window.atlas.setupSave(values(), $('browser').checked);
    $('next').disabled = false;
    if (result?.error) $('error').textContent = result.error;
  });

  window.atlas.setupInfo().then((data) => {
    info = data;
    $('language').replaceChildren(...info.languages.map((l) => option(l)));
    $('provider').replaceChildren(...info.providers.map((p) => option(p.id, p.label)));
    for (const [name, value] of Object.entries(info.form)) {
      const field = wizard.elements[name];
      if (field && value) field.value = value;
    }
    providerChanged(Boolean(info.form.model));
    $('folder').textContent = info.workspace;
    $('cancel').hidden = !info.onboarded;
    show(0);
  });
})();
