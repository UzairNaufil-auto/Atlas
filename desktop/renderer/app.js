// Wires the window to Atlas. All model and file text is inserted with
// textContent, never as HTML.
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const log = $('log'), input = $('input'), sendBtn = $('send');
  const approval = $('approval'), allow = $('allow'), deny = $('deny'), chats = $('chats');
  const side = $('side'), stopBtn = $('stop');
  const steps = new Map(); // tool call id -> its activity line
  let currentTitle = '';
  let busy = false;
  let typing = null; // { timer, finish }
  let request = null;

  // The orb shows the state; it is no longer spelled out on screen.
  const show = (state) => {
    window.orb.setState(state);
    document.body.classList.toggle('live', state !== 'idle');
  };
  const idle = () => show('idle');

  // Follow new text only if the user has not scrolled up to read something older.
  const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  const toBottom = () => (log.scrollTop = log.scrollHeight);

  function place(row, force) {
    const follow = atBottom();
    log.append(row);
    document.body.classList.add('chatting');
    if (follow || force) toBottom();
  }

  function add(kind, text) {
    const row = document.createElement('div');
    row.className = `msg ${kind}`;
    const body = document.createElement('span');
    body.textContent = text;
    row.append(body);
    place(row, kind === 'user');
    return { row, body };
  }

  const button = (text, className, onClick) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = text;
    el.className = className;
    el.addEventListener('click', onClick);
    return el;
  };

  // ── Your messages can be edited ─────────────────────────────────
  function addUser(text, index) {
    const message = add('user', text);
    message.text = text;
    message.index = index;
    message.row.append(button('EDIT', 'edit', () => startEdit(message)));
    return message;
  }

  function startEdit(message) {
    if (busy || message.index === undefined || log.querySelector('textarea')) return;
    stopTyping();
    const original = [...message.row.children];
    const box = document.createElement('textarea');
    box.value = message.text;
    const warn = document.createElement('small');
    warn.textContent = 'Resending removes everything below. Files already changed stay changed.';
    const cancel = () => message.row.replaceChildren(...original);
    const resend = () => {
      const text = box.value.trim();
      if (text && !busy) sendEdit(message, text);
    };
    const actions = document.createElement('div');
    actions.className = 'row';
    actions.append(button('CANCEL', '', cancel), button('RESEND', '', resend));
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') cancel();
      else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        resend();
      }
    });
    message.row.replaceChildren(box, warn, actions);
    box.focus();
  }

  async function sendEdit(message, text) {
    // Drop this message and everything below, then show the new one.
    while (message.row.nextSibling) message.row.nextSibling.remove();
    message.row.remove();
    await turn(text, () => window.atlas.edit(message.index, text), true);
  }

  // ── Activity lines ──────────────────────────────────────────────
  const short = (v) => {
    const s = String(v ?? '').replace(/\s+/g, ' ');
    return s.length > 60 ? `${s.slice(0, 60)}…` : s;
  };
  const LABELS = {
    read_file: (a) => `Read ${short(a.path)}`,
    list_dir: (a) => `Listed ${a.path === '.' ? 'the workspace' : short(a.path)}`,
    write_file: (a) => `Wrote ${short(a.path)}`,
    run_shell: (a) => `Ran ${short(a.command)}`,
    save_memory: () => 'Updated memory',
    read_memory: (a) => `Recalled ${short(a.topic)}`,
    web_search: (a) => `Searched the web for ${short(a.query)}`,
    read_webpage: (a) => `Read ${short(a.url)}`,
    read_skill: (a) => `Used the skill ${short(a.name)}`,
    create_skill: (a) => `Created the skill ${short(a.name)}`,
    install_skill: (a) => `Installed a skill from ${short(a.path)}`,
    clone_repo: (a) => `Downloaded ${short(a.repo)}`,
    edit_file: (a) => `Edited ${short(a.path)}`,
    preview_url: (a) => `Got a local address for ${short(a.path)}`,
    check_page: (a) => `Checked the page ${short(a.path)}`,
    ask_user: (a) => `Asked you ${a.questions?.length ?? 'some'} questions`,
    search_files: (a) => `Searched files for ${short(a.query)}`,
    update_plan: () => 'Updated the plan',
  };

  function addStep({ id, name, args }) {
    let parsed = {};
    try {
      parsed = JSON.parse(args || '{}') ?? {};
    } catch {
      // shown raw below
    }
    const row = document.createElement('details');
    row.className = 'step';
    const summary = document.createElement('summary');
    const mcpName = name.match(/^mcp__(.+?)__(.+)$/);
    const label = LABELS[name] ? LABELS[name](parsed) : mcpName ? `${mcpName[1]}: ${mcpName[2]}` : name;
    summary.textContent = `${label}…`;
    const input_ = document.createElement('pre');
    input_.textContent = `${name}\n${Object.entries(parsed).map(([k, v]) => `${k}: ${v}`).join('\n') || args}`;
    const output = document.createElement('pre');
    output.textContent = 'Working…';
    row.append(summary, input_, output);
    steps.set(id, { row, summary, output, label });
    place(row);
  }

  function finishStep({ id, ok, result }) {
    const step = steps.get(id);
    if (!step) return;
    step.output.textContent = result || '(no output)';
    step.row.classList.toggle('failed', !ok);
    const why = /^The user denied/.test(result) ? 'denied' : /^Stopped by/.test(result) ? 'stopped' : 'failed';
    step.summary.textContent = ok ? step.label : `${step.label} (${why})`;
  }

  function clearLog() {
    stopTyping();
    window.panel.plan([]);
    steps.clear();
    log.replaceChildren();
    document.body.classList.remove('chatting');
  }

  function showHistory(messages) {
    clearLog();
    for (const m of messages) {
      if (m.role === 'user') addUser(m.content, m.index);
      else if (m.role === 'tool') {
        if (m.name === 'update_plan' && m.ok) {
          try {
            window.panel.plan(JSON.parse(m.args).steps);
          } catch {
            // an unreadable old plan is simply not shown
          }
        }
        addStep(m);
        finishStep(m);
      } else add('atlas', m.content);
    }
    toBottom();
  }

  function setBusy(value) {
    busy = value;
    sendBtn.hidden = value;
    stopBtn.hidden = !value;
    stopBtn.disabled = false;
    for (const el of [$('newChat'), $('pickFolder'), $('defaultFolder')]) el.disabled = value;
    side.classList.toggle('busy', value);
  }

  function stop() {
    if (!busy) return;
    stopBtn.disabled = true;
    closeApproval();
    window.atlas.stop();
  }

  // Show the rest of a half-revealed reply at once.
  function stopTyping() {
    if (!typing) return;
    clearInterval(typing.timer);
    typing.finish();
    typing = null;
  }

  // Reveal the reply while the orb "speaks".
  function speak(text) {
    stopTyping();
    const { body } = add('atlas', '');
    show('speak');
    const step = Math.max(2, Math.ceil(text.length / 180));
    let at = 0;
    const timer = setInterval(() => {
      const follow = atBottom();
      at += step;
      body.textContent = text.slice(0, at);
      if (follow) toBottom();
      if (at >= text.length) {
        stopTyping();
        idle();
      }
    }, 33);
    typing = { timer, finish: () => (body.textContent = text) };
  }

  function fail(message) {
    stopTyping();
    add('error', message);
    idle();
  }

  const setTitle = (t) => {
    currentTitle = t || '';
    $('title').textContent = t || 'New chat';
  };

  const empty = (text) => {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = text;
    return li;
  };

  async function loadChats() {
    const list = await window.atlas.chats();
    const items = list.map((s) => {
      const li = document.createElement('li');
      const name = button(s.title, s.title === currentTitle ? 'name current' : 'name', () => openChat(s.file));
      name.title = s.title;
      li.append(name);
      return li;
    });
    chats.replaceChildren(...(items.length ? items : [empty('No saved chats yet')]));
  }

  async function openChat(file) {
    if (busy) return;
    const result = await window.atlas.resume(file);
    if (result.error) return fail(result.error);
    setTitle(result.title);
    showHistory(result.messages);
    idle();
    loadChats();
  }

  async function loadSkills() {
    const list = await window.atlas.skills();
    const items = list.map((s) => {
      const li = document.createElement('li');
      const name = button(s.name, 'name', () => {
        input.value = `Use the ${s.name} skill: ${input.value}`;
        input.focus();
      });
      name.title = s.description;
      const remove = button('×', '', async () => {
        const result = await window.atlas.removeSkill(s.name);
        if (result.error) fail(result.error);
        loadSkills();
      });
      remove.setAttribute('aria-label', `Remove ${s.name}`);
      li.append(name, remove);
      return li;
    });
    $('skills').replaceChildren(...(items.length ? items : [empty('None yet')]));
  }

  async function loadMcp() {
    const { servers, error } = await window.atlas.mcp();
    const items = servers.map((s) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = `${s.name} · ${s.status.split(':')[0]}`;
      name.title = s.status;
      const trust = button(s.trusted ? 'AUTO' : 'ASK', '', async () => {
        const result = await window.atlas.mcpTrust(s.name, !s.trusted);
        if (result.error) fail(result.error);
        loadMcp();
      });
      trust.title = 'Ask before every action, or allow automatically until Atlas closes';
      li.append(name, trust);
      return li;
    });
    $('mcpList').replaceChildren(...(items.length ? items : [empty(error || 'None yet')]));
  }
  async function mcpAction(call) {
    const result = await call();
    if (result?.error) fail(result.error);
    loadMcp();
  }
  $('addPlaywright').addEventListener('click', () => mcpAction(window.atlas.mcpPlaywright));
  $('reloadMcp').addEventListener('click', () => mcpAction(window.atlas.mcpReload));
  $('editMcp').addEventListener('click', () => window.atlas.mcpEdit());

  // Sends a message (new or edited) and shows what comes back.
  async function turn(text, call, isEdit) {
    setBusy(true);
    const sent = addUser(text);
    show('think');
    try {
      const result = await call();
      if (result.error) {
        // A failed edit leaves the chat as it was; a failed send gives the text back.
        if (isEdit) showHistory(result.messages);
        else sent.row.remove();
        input.value = text;
        fail(result.error);
      } else {
        sent.index = result.index;
        setTitle(result.title);
        speak(result.reply);
      }
    } catch (err) {
      sent.row.remove();
      input.value = text;
      fail(err.message);
    } finally {
      setBusy(false);
      closeApproval();
      loadChats();
      loadSkills();
      input.focus();
    }
  }

  async function submit() {
    const text = input.value.trim();
    if (!text || busy) return;
    stopTyping();
    input.value = '';
    await turn(text, () => window.atlas.send(text), false);
  }

  // ── Approval ────────────────────────────────────────────────────
  // Deny has focus, Escape denies, and Allow only works after a short delay and
  // by mouse or deliberate Tab, so a stray Enter or double-click cannot approve.
  let armTimer = null;
  function openApproval(event) {
    request = event.id;
    $('approvalText').textContent = event.summary;
    approval.hidden = false;
    input.disabled = true;
    allow.disabled = true;
    allow.tabIndex = 0;
    clearTimeout(armTimer);
    armTimer = setTimeout(() => (allow.disabled = false), 700);
    deny.focus();
    show('approval');
  }
  // ── Question forms ──────────────────────────────────────────────
  const questions = $('questions');
  let form = null; // { id, form }

  const tag = (name, props = {}) => Object.assign(document.createElement(name), props);

  function openQuestions(event) {
    form = event;
    $('questionsTitle').textContent = event.form.title;
    $('questionsBody').replaceChildren(
      ...event.form.questions.map((q, i) => {
        const set = tag('fieldset');
        const hint = q.type === 'multiple' ? ' (choose any)' : '';
        set.append(tag('legend', { textContent: `${i + 1}. ${q.question}${hint}` }));
        for (const option of q.options) {
          const label = tag('label');
          label.append(
            tag('input', { type: q.type === 'single' ? 'radio' : 'checkbox', name: `q${i}`, value: option }),
            tag('span', { textContent: option })
          );
          set.append(label);
        }
        const own = tag('input', { type: 'text', className: 'own', maxLength: 1000 });
        own.placeholder = q.options.length ? 'Other…' : 'Your answer…';
        own.setAttribute('aria-label', `Own answer to question ${i + 1}`);
        // Typing your own answer replaces a picked radio button; picking one clears the text.
        if (q.type === 'single') {
          own.addEventListener('input', () => set.querySelectorAll('input[type=radio]').forEach((r) => (r.checked = false)));
          set.addEventListener('change', (e) => {
            if (e.target.type === 'radio') own.value = '';
          });
        }
        set.append(own);
        return set;
      })
    );
    questions.hidden = false;
    input.disabled = true;
    $('questionsBody').scrollTop = 0;
    questions.querySelector('input')?.focus();
    show('approval');
  }

  function closeQuestions() {
    form = null;
    questions.hidden = true;
    input.disabled = false;
  }

  function sendForm(skip) {
    if (!form) return;
    const answers = skip
      ? null
      : [...$('questionsBody').querySelectorAll('fieldset')].map((set) => {
          const picked = [...set.querySelectorAll('input:checked')].map((box) => box.value);
          const own = set.querySelector('.own').value.trim();
          return own ? [...picked, own] : picked;
        });
    window.atlas.answerForm(form.id, answers);
    closeQuestions();
    show('think');
  }
  questions.addEventListener('submit', (e) => {
    e.preventDefault();
    sendForm(false);
  });
  $('skipQuestions').addEventListener('click', () => sendForm(true));
  $('stopQuestions').addEventListener('click', stop);

  function closeApproval() {
    closeQuestions();
    request = null;
    approval.hidden = true;
    input.disabled = false;
  }
  function answer(approved) {
    if (request === null) return;
    window.atlas.answer(request, approved);
    closeApproval();
    show('think');
  }
  allow.addEventListener('click', () => answer(true));
  deny.addEventListener('click', () => answer(false));

  window.atlas.onEvent((e) => {
    if (e.type === 'approval') openApproval(e);
    else if (e.type === 'questions') openQuestions(e);
    else if (e.type === 'tool') {
      addStep(e);
      show('tool');
    } else if (e.type === 'tool_done') {
      finishStep(e);
      window.panel.refresh();
    } else if (e.type === 'plan') window.panel.plan(e.steps);
    else if (e.type === 'shell_start') window.panel.shellStart(e);
    else if (e.type === 'shell_output') window.panel.shellOutput(e);
    else if (e.type === 'shell_end') window.panel.shellEnd(e);
    else if (e.type === 'state' && e.state === 'thinking') show('think');
    else if (e.type === 'notice') add('notice', e.text);
    else if (e.type === 'title') {
      setTitle(e.title);
      loadChats();
    }
  });

  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') answer(false);
  });

  $('newChat').addEventListener('click', async () => {
    if (!(await window.atlas.newChat())) return;
    clearLog();
    setTitle('');
    idle();
    input.focus();
    loadChats();
  });

  stopBtn.addEventListener('click', stop);
  $('settings').addEventListener('click', async () => {
    const result = await window.atlas.settings();
    if (result.error) fail(result.error);
  });
  $('stopApproval').addEventListener('click', stop);

  // ── Sidebar ─────────────────────────────────────────────────────
  let closeTimer = null;
  function openSide() {
    clearTimeout(closeTimer);
    if (side.classList.contains('open')) return;
    side.classList.add('open');
    $('menu').setAttribute('aria-expanded', 'true');
    loadChats();
    loadSkills();
    loadMcp();
  }
  function closeSide() {
    clearTimeout(closeTimer);
    side.classList.remove('open');
    $('menu').setAttribute('aria-expanded', 'false');
  }
  const closeSoon = () => {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(closeSide, 300);
  };
  $('edge').addEventListener('mouseenter', openSide);
  $('edge').addEventListener('mouseleave', closeSoon);
  side.addEventListener('mouseenter', openSide);
  side.addEventListener('mouseleave', closeSoon);
  $('menu').addEventListener('click', () => (side.classList.contains('open') ? closeSide() : openSide()));
  log.addEventListener('pointerdown', closeSide);
  input.addEventListener('focus', closeSide);

  const setFolder = (dir) => ($('folder').textContent = dir);
  async function pickFolder(useDefault) {
    const result = await window.atlas.pickWorkspace(useDefault);
    if (result.error) return fail(result.error);
    setFolder(result.workspace);
    window.panel.reset();
  }
  $('undo').addEventListener('click', async () => {
    const result = await window.atlas.undo();
    if (result.error) return fail(result.error);
    if (result.text) add('notice', result.text);
    window.panel.refresh();
  });
  $('pickFolder').addEventListener('click', () => pickFolder(false));
  $('defaultFolder').addEventListener('click', () => pickFolder(true));
  async function addSkill(folder) {
    const result = await window.atlas.addSkill(folder);
    if (result.error) fail(result.error);
    loadSkills();
  }
  $('addSkill').addEventListener('click', () => addSkill(false));
  $('addSkillFolder').addEventListener('click', () => addSkill(true));
  $('createSkill').addEventListener('click', () => {
    closeSide();
    input.value = 'Create a new skill with me. Ask me what you need to know first. I want a skill that ';
    input.focus();
  });
  $('openSkills').addEventListener('click', () => window.atlas.openSkills());

  window.atlas.info().then((info) => {
    $('model').textContent = info.model;
    setFolder(info.workspace);
    setTitle(info.title);
    showHistory(info.messages);
    if (info.error) fail(info.error);
  });
  loadChats();
  input.focus();
})();
