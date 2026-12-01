/**
 * PhysioHead Live - moderator desk (live-moderator.html).
 * Webinar setup, Go live / End, the question queue, chat control and polls.
 */
import { createStore, isDemoMode } from './store.js';
import {
  LIMITS, cleanPoll, parseYouTubeId, sortQuestions, pollPercentages, displayName,
  summarizeAttendance, attendanceCsv, isPosterDataUrl,
} from './logic.js';
import { el, clear, formatTime, formatDateTime, errorMessage } from './dom.js';

const $ = (id) => document.getElementById(id);

const state = {
  store: null,
  webinar: null,
  questions: [],
  pending: [],
  polls: [],
  chat: [],
  attendance: [],
  stats: { peak: 0 },
  poster: null,
  archive: [],
  setupDirty: false,
  setupFilled: false,
  subscribed: false,
};

let alertTimer = null;
function showAlert(message, sticky = false) {
  const box = $('mod-alert');
  clearTimeout(alertTimer);
  box.textContent = message || '';
  box.hidden = !message;
  if (message && !sticky) alertTimer = setTimeout(() => { box.hidden = true; }, 6000);
}

/** Run a store action; report failures in the alert strip. */
function run(promise, okMessage) {
  return promise
    .then(() => { if (okMessage) showAlert(okMessage); return true; })
    .catch((error) => { showAlert(errorMessage(error)); return false; });
}

const mini = (text, onClick, extra = '') => el('button', {
  type: 'button', class: `live-mini ${extra}`.trim(), text, onClick,
});

// ---- webinar setup ------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');
function toLocalInput(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fillSetup() {
  const w = state.webinar || {};
  $('mod-title').value = w.title || '';
  $('mod-starts').value = toLocalInput(w.startsAt);
  $('mod-speakers').value = w.speakers || '';
  $('mod-description').value = w.description || '';
  $('mod-video').value = w.videoId || '';
  state.setupDirty = false;
  state.setupFilled = true;
}

function renderStatus() {
  const w = state.webinar;
  const status = w?.status || 'scheduled';
  const badge = $('mod-badge');
  badge.className = `live-badge is-${status}`;
  badge.textContent = {
    live: 'Live', break: 'Break (poster)', scheduled: 'Not live', ended: 'Ended', poster: 'Ended (poster)',
  }[status];

  const hasVideo = !!parseYouTubeId(w?.videoId || '');
  $('mod-go-live').disabled = status === 'live';
  // The poster can be shown from any on-air or finished state, and switched
  // between its two messages; only the one already showing is pointless.
  const chosen = $('mod-poster-message').value;
  $('mod-poster-view').disabled = status === 'scheduled' || status === chosen;
  $('mod-end').disabled = !['live', 'break', 'poster'].includes(status);
  $('mod-status-hint').textContent = {
    scheduled: hasVideo
      ? 'The audience sees a countdown. Press Go live once the Zoom broadcast is running on YouTube.'
      : 'The audience sees a countdown. When the broadcast starts, paste its YouTube link above and press Go live.',
    live: 'The audience is watching the broadcast now.',
    ended: 'The audience sees the replay. Q&A and chat are closed. Reset when you are ready to set up the next webinar.',
    poster: 'The audience sees the waiting-screen picture with "Thank you for attending". Q&A and chat are closed. Press Go live to bring the video back, End webinar to show the replay, or Reset when you are done.',
    break: 'The audience sees the waiting-screen picture with "We will be back soon". Q&A and chat stay open. Press Go live to bring the video back.',
  }[status];

  $('mod-slow').value = String(w?.chatSlowSeconds || 0);
  $('mod-lock').checked = !!w?.chatLocked;
  if (!state.setupFilled || !state.setupDirty) fillSetup();
}

function bindSetup() {
  const form = $('mod-setup-form');
  form.addEventListener('input', () => { state.setupDirty = true; $('mod-video-error').hidden = true; });
  const videoError = (text) => {
    $('mod-video-error').textContent = text;
    $('mod-video-error').hidden = false;
    $('mod-video').focus();
  };

  /** Save the form. The YouTube link may stay empty until the broadcast starts. */
  const saveSetup = (message = 'Webinar details saved.') => {
    const rawVideo = $('mod-video').value.trim();
    const videoId = rawVideo ? parseYouTubeId(rawVideo) : '';
    if (videoId === null) { videoError('Not a valid YouTube link.'); return Promise.resolve(false); }
    const starts = $('mod-starts').value ? new Date($('mod-starts').value).getTime() : 0;
    return run(state.store.saveWebinar({
      title: $('mod-title').value.trim().slice(0, 160),
      startsAt: Number.isFinite(starts) ? starts : 0,
      speakers: $('mod-speakers').value.trim().slice(0, 300),
      description: $('mod-description').value.trim().slice(0, 1500),
      videoId,
    }), message).then((ok) => { if (ok) { state.setupDirty = false; fillSetup(); } return ok; });
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    saveSetup();
  });

  // Go live saves whatever is in the form first, so the link can be pasted
  // at the last moment and the broadcast started with one click.
  $('mod-go-live').addEventListener('click', async () => {
    const rawVideo = $('mod-video').value.trim();
    if (!rawVideo) { videoError('Paste the YouTube link of the broadcast first, then press Go live.'); return; }
    if (!parseYouTubeId(rawVideo)) { videoError('Not a valid YouTube link.'); return; }
    if (state.setupDirty || !state.webinar) {
      if (!(await saveSetup(''))) return;
    }
    run(state.store.setStatus('live'), 'You are live. The audience now sees the broadcast.');
  });
  $('mod-poster-view').addEventListener('click', () => {
    const choice = $('mod-poster-message').value === 'poster' ? 'poster' : 'break';
    const text = choice === 'poster' ? 'Thank you for attending' : 'We will be back soon';
    run(state.store.setStatus(choice), `The audience now sees the picture with "${text}".`);
  });
  $('mod-poster-message').addEventListener('change', renderStatus);
  $('mod-end').addEventListener('click', () => {
    if (!window.confirm('End the webinar? The audience will see the replay, and Q&A and chat will close.')) return;
    run(state.store.setStatus('ended'), 'Webinar ended.');
  });
  $('mod-reset').addEventListener('click', () => {
    if (!window.confirm('Reset the room? All questions, polls and chat from this webinar will be cleared for the audience. This cannot be undone.')) return;
    run(state.store.resetRoom(), 'Room reset. Set up the next webinar.');
  });
}

// ---- questions ----------------------------------------------------------
function questionRow(q, actions, chip) {
  return el('article', { class: 'live-mod-row' },
    el('div', { class: 'live-mod-row-body' },
      el('p', { class: 'live-question-text', text: q.text }),
      el('p', { class: 'live-byline' },
        el('span', { text: displayName(q.name, q.role) }),
        el('time', { text: formatTime(q.createdAt) }),
        chip)),
    el('div', { class: 'live-mod-row-actions' }, actions));
}

function renderQuestions() {
  const box = clear($('mod-questions'));
  const { open, answered } = sortQuestions(state.questions);
  const group = (title, count) => el('h3', { class: 'live-group', text: `${title} (${count})` });

  box.append(group('Waiting for you', state.pending.length));
  if (!state.pending.length) box.append(el('p', { class: 'live-mod-none', text: 'No questions waiting.' }));
  state.pending.forEach((q) => box.append(questionRow(q, [
    mini('Approve', () => run(state.store.approve(q)), 'is-primary'),
    mini('Reject', () => run(state.store.reject(q))),
  ])));

  box.append(group('Approved', open.length));
  if (!open.length) box.append(el('p', { class: 'live-mod-none', text: 'Approved questions appear here, most upvoted first.' }));
  open.forEach((q) => box.append(questionRow(q, [
    mini('Mark answered', () => run(state.store.markAnswered(q.id, true)), 'is-primary'),
    mini('Remove', () => { if (window.confirm('Remove this question for everyone?')) run(state.store.removeQuestion(q.id)); }),
  ], el('span', { class: 'live-chip is-done', text: `▲ ${q.votes || 0}` }))));

  if (answered.length) {
    box.append(group('Answered', answered.length));
    answered.forEach((q) => box.append(questionRow(q, [
      mini('Reopen', () => run(state.store.markAnswered(q.id, false))),
      mini('Remove', () => { if (window.confirm('Remove this question for everyone?')) run(state.store.removeQuestion(q.id)); }),
    ])));
  }
}

// ---- chat ---------------------------------------------------------------
function renderChat() {
  const box = clear($('mod-chat'));
  if (!state.chat.length) box.append(el('p', { class: 'live-mod-none', text: 'No chat messages yet.' }));
  state.chat.slice().reverse().forEach((m) => {
    box.append(el('article', { class: 'live-mod-row' },
      el('div', { class: 'live-mod-row-body' },
        el('p', { class: 'live-byline' }, el('span', { text: displayName(m.name, m.role) }), el('time', { text: formatTime(m.createdAt) })),
        el('p', { class: 'live-chat-text', text: m.text })),
      el('div', { class: 'live-mod-row-actions' }, mini('Delete', () => run(state.store.deleteChat(m.id))))));
  });
}

function bindChat() {
  const apply = () => run(state.store.setChat({
    locked: $('mod-lock').checked,
    slowSeconds: Number($('mod-slow').value),
  }));
  $('mod-slow').addEventListener('change', apply);
  $('mod-lock').addEventListener('change', apply);
}

// ---- polls --------------------------------------------------------------
function renderPolls() {
  const box = clear($('mod-polls'));
  if (!state.polls.length) box.append(el('p', { class: 'live-mod-none', text: 'No polls yet. Prepare one below, then launch it when the moment comes.' }));
  state.polls.forEach((poll) => {
    const percents = pollPercentages(poll.counts);
    const total = poll.counts.reduce((a, b) => a + (b || 0), 0);
    const actions = [];
    if (poll.status === 'draft') actions.push(mini('Launch', () => run(state.store.setPollStatus(poll.id, 'open')), 'is-primary'));
    if (poll.status === 'open') actions.push(mini('Close', () => run(state.store.setPollStatus(poll.id, 'closed')), 'is-primary'));
    actions.push(mini('Delete', () => { if (window.confirm('Delete this poll and its results?')) run(state.store.deletePoll(poll.id)); }));
    box.append(el('article', { class: `live-poll is-${poll.status}` },
      el('p', { class: 'live-poll-status', text: { draft: 'Draft (not visible)', open: 'Open now', closed: 'Closed' }[poll.status] }),
      el('h3', { class: 'live-poll-question', text: poll.question }),
      el('div', { class: 'live-poll-options' }, poll.options.map((option, i) => {
        const bar = el('span', { class: 'live-poll-bar' });
        bar.style.width = `${percents[i]}%`;
        return el('div', { class: 'live-poll-result' }, bar,
          el('span', { class: 'live-poll-label', text: option }),
          el('span', { class: 'live-poll-percent', text: `${poll.counts[i] || 0} · ${percents[i]}%` }));
      })),
      el('p', { class: 'live-poll-total', text: `${total} ${total === 1 ? 'vote' : 'votes'}` }),
      el('div', { class: 'live-mod-row-actions' }, actions)));
  });
}

function addOptionInput(value = '') {
  const box = $('mod-poll-options');
  if (box.children.length >= LIMITS.pollMax) return;
  const index = box.children.length + 1;
  const input = el('input', { type: 'text', maxlength: String(LIMITS.pollOption), value, 'aria-label': `Option ${index}`, placeholder: `Option ${index}` });
  const row = el('div', { class: 'live-mod-option' }, input,
    mini('Remove', () => { if (box.children.length > LIMITS.pollMin) { row.remove(); syncOptionButtons(); } }));
  box.append(row);
  syncOptionButtons();
}

function syncOptionButtons() {
  const box = $('mod-poll-options');
  $('mod-poll-add').disabled = box.children.length >= LIMITS.pollMax;
  box.querySelectorAll('.live-mini').forEach((b) => { b.disabled = box.children.length <= LIMITS.pollMin; });
}

function bindPolls() {
  addOptionInput();
  addOptionInput();
  $('mod-poll-add').addEventListener('click', () => addOptionInput());
  $('mod-poll-form').addEventListener('input', () => { $('mod-poll-error').hidden = true; });
  $('mod-poll-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const draft = cleanPoll({
      question: $('mod-poll-question').value,
      options: Array.from($('mod-poll-options').querySelectorAll('input')).map((i) => i.value),
    });
    if (!draft) { $('mod-poll-error').hidden = false; return; }
    run(state.store.createPoll(draft), 'Poll saved as a draft. Press Launch to show it to the audience.').then((ok) => {
      if (!ok) return;
      $('mod-poll-question').value = '';
      clear($('mod-poll-options'));
      addOptionInput();
      addOptionInput();
    });
  });
}

// ---- sign-in and start --------------------------------------------------
function subscribe() {
  if (state.subscribed) return;
  state.subscribed = true;
  const { store } = state;
  store.onWebinar((w) => { state.webinar = w; renderStatus(); });
  store.onQuestions((list) => { state.questions = list; renderQuestions(); });
  store.onPending((list) => { state.pending = list; renderQuestions(); });
  store.onPolls((list) => { state.polls = list; renderPolls(); });
  store.onChat((list) => { state.chat = list; renderChat(); });
  store.onPresenceCount((n) => {
    const box = $('mod-presence');
    box.hidden = isDemoMode();
    box.textContent = `${n} connected now`;
    notePeak(n);
  });
  store.onAttendance((list) => { state.attendance = list; });
  store.onStats((stats) => { state.stats = stats; });
  store.onPoster((poster) => { state.poster = poster; renderPoster(); });
  store.onArchiveIndex((list) => { state.archive = list; renderArchive(); });
  store.indexOldArchives().catch(() => {});
  store.onConnection((connected) => {
    if (!connected) showAlert('Connection lost. Reconnecting…', true);
    else if ($('mod-alert').textContent.startsWith('Connection lost')) showAlert('');
  });
}

async function start() {
  const demo = isDemoMode();
  $('mod-preview-note').hidden = !demo;
  if (demo && new URLSearchParams(window.location.search).get('demo') === '1') {
    $('mod-open-live').href = 'live.html?demo=1';
    $('mod-open-speaker').href = 'live-speaker.html?demo=1';
  }
  bindSetup();
  bindChat();
  bindPolls();
  bindPoster();
  bindReports();

  try {
    state.store = await createStore();
    await state.store.ready();
  } catch (error) {
    console.error('PhysioHead Live: could not open the live room', error);
    $('mod-signin').hidden = false;
    $('mod-signin-error').hidden = false;
    $('mod-signin-error').textContent = 'The live room cannot be reached. Check your connection and refresh.';
    return;
  }

  state.store.onModerator((isModerator) => {
    $('mod-signin').hidden = isModerator;
    $('mod-desk').hidden = !isModerator;
    if (isModerator) subscribe();
  });

  $('mod-signin-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const error = $('mod-signin-error');
    error.hidden = true;
    state.store.signIn($('mod-email').value.trim(), $('mod-password').value)
      .then(() => { $('mod-password').value = ''; })
      .catch(() => {
        error.textContent = 'That email and password are not a moderator account.';
        error.hidden = false;
      });
  });
  $('mod-signout').addEventListener('click', () => {
    state.store.signOut().then(() => window.location.reload());
  });
}

start();

// ---- peak audience ------------------------------------------------------------
// The highest number of people connected at once while live, saved at most
// every 15 seconds so a rush of arrivals does not mean a rush of writes.
let peakSeen = 0;
let peakTimer = null;
function notePeak(count) {
  if (state.webinar?.status !== 'live' && state.webinar?.status !== 'break') return;
  peakSeen = Math.max(peakSeen, count);
  if (peakTimer) return;
  peakTimer = setTimeout(() => {
    peakTimer = null;
    state.store.recordPeak(peakSeen).catch(() => {});
  }, 15000);
}

// ---- waiting-screen picture -------------------------------------------------------
function renderPoster() {
  const box = clear($('mod-poster-preview'));
  if (state.poster) box.append(el('img', { src: state.poster, alt: 'Waiting-screen picture' }));
  else box.append(el('span', { text: 'No picture' }));
  $('mod-poster-remove').hidden = !state.poster;
}

/** Shrink a chosen picture to at most 1280×720 and store it as a JPEG. */
async function posterFromFile(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = url;
    });
    const scale = Math.min(1, 1280 / img.naturalWidth, 720 / img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0a1a3a'; // behind transparent parts of a PNG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.82, 0.7, 0.55]) {
      const data = canvas.toDataURL('image/jpeg', quality);
      if (isPosterDataUrl(data)) return data;
    }
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function bindPoster() {
  const error = $('mod-poster-error');
  $('mod-poster-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    error.hidden = true;
    if (!file) return;
    const fail = (text) => { error.textContent = text; error.hidden = false; };
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { fail('Please choose a JPEG, PNG or WebP picture.'); return; }
    if (file.size > 25 * 1024 * 1024) { fail('That picture is too large. Please choose one under 25 MB.'); return; }
    let data;
    try { data = await posterFromFile(file); } catch { data = null; }
    if (!data) { fail('That picture could not be prepared. Please try another one.'); return; }
    run(state.store.setPoster(data), 'Picture saved. It appears behind the countdown.');
  });
  $('mod-poster-remove').addEventListener('click', () => {
    if (!window.confirm('Remove the waiting-screen picture?')) return;
    run(state.store.setPoster(null), 'Picture removed.');
  });
}

// ---- reports ----------------------------------------------------------------------
let regionNames = null;
try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { /* old browser */ }
const countryName = (code) => {
  if (!code) return 'Unknown';
  try { return regionNames?.of(code) || code; } catch { return code; }
};
const asList = (value) => (Array.isArray(value)
  ? value
  : Object.entries(value || {}).map(([id, item]) => ({ id, ...item })));

const tile = (value, label) => el('div', { class: 'live-report-tile' },
  el('span', { class: 'live-report-value', text: String(value) }),
  el('span', { class: 'live-report-label', text: label }));

const barRow = (label, count, percent) => {
  const bar = el('span', { class: 'live-poll-bar' });
  bar.style.width = `${percent}%`;
  return el('div', { class: 'live-poll-result' }, bar,
    el('span', { class: 'live-poll-label', text: label }),
    el('span', { class: 'live-poll-percent', text: `${count} · ${percent}%` }));
};

function downloadCsv(list, title, when) {
  const csv = `﻿${attendanceCsv(list, countryName)}`; // the mark lets Excel read Turkish letters
  const day = new Date(when || Date.now()).toISOString().slice(0, 10);
  const slug = (title || 'webinar').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'webinar';
  const link = el('a', {
    href: URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })),
    download: `physiohead-${slug}-${day}.csv`,
  });
  document.body.append(link);
  link.click();
  setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 1000);
}

/** Fill and open the report window. */
function showReport({ kicker, webinar, attendance, stats, questions, polls }) {
  const people = asList(attendance);
  const summary = summarizeAttendance(people);
  const approved = asList(questions);
  const pollList = asList(polls).filter((p) => p.status !== 'draft');
  const body = clear($('mod-report-body'));

  $('mod-report-kicker').textContent = kicker;
  $('mod-report-title').textContent = webinar?.title || 'Untitled webinar';
  $('mod-report-date').textContent = webinar?.startsAt ? formatDateTime(webinar.startsAt) : '';

  body.append(el('div', { class: 'live-report-tiles' },
    tile(summary.viewers, 'viewers'),
    tile(stats?.peak || 0, 'at the same time (most)'),
    tile(`${summary.avgMinutes} min`, 'average watch time'),
    tile(approved.length, 'questions')));

  if (!summary.viewers) {
    body.append(el('p', { class: 'live-mod-none', text: 'No viewers were counted. Viewers are counted only while the webinar is live.' }));
  }

  if (summary.countries.length) {
    body.append(el('h3', { text: 'Countries' }));
    body.append(el('div', { class: 'live-poll-options' }, summary.countries.map((c) => barRow(
      countryName(c.code), c.count, Math.round((c.count / summary.viewers) * 100),
    ))));
    body.append(el('p', { class: 'live-mod-hint', text: 'Countries are the ones viewers chose when they joined. For anyone who did not choose, the country is estimated from their time zone.' }));
  }

  if (pollList.length) {
    body.append(el('h3', { text: 'Polls' }));
    pollList.forEach((poll) => {
      const counts = (poll.options || []).map((_, i) => Number(poll.counts?.[i]) || 0);
      const percents = pollPercentages(counts);
      body.append(el('div', { class: 'live-poll' },
        el('h4', { class: 'live-poll-question', text: poll.question }),
        el('div', { class: 'live-poll-options' }, (poll.options || []).map((option, i) => barRow(option, counts[i], percents[i])))));
    });
  }

  body.append(el('h3', { text: `People who gave their name (${summary.participants.length})` }));
  if (!summary.participants.length) {
    body.append(el('p', { class: 'live-mod-none', text: 'Nobody gave their name. A name is optional when joining and needed only to ask a question or chat.' }));
  } else {
    const rows = summary.participants.map((p) => el('tr', {},
      el('td', { text: p.name }), el('td', { text: p.role || '' }),
      el('td', { text: p.country ? countryName(p.country) : '' }), el('td', { text: String(p.minutes || 0) })));
    body.append(el('div', { class: 'live-report-tablewrap' }, el('table', { class: 'live-report-table' },
      el('thead', {}, el('tr', {}, el('th', { text: 'Name' }), el('th', { text: 'Profession' }), el('th', { text: 'Country' }), el('th', { text: 'Minutes' }))),
      el('tbody', {}, rows))));
  }

  if (people.length) {
    body.append(el('div', { class: 'live-mod-actions' }, el('button', {
      type: 'button',
      class: 'button primary',
      text: 'Download spreadsheet (CSV)',
      onClick: () => downloadCsv(people, webinar?.title, webinar?.startsAt),
    })));
  }

  const dialog = $('mod-report');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function renderArchive() {
  const box = clear($('mod-archive'));
  if (!state.archive?.length) {
    box.append(el('p', { class: 'live-mod-none', text: 'No past webinars yet.' }));
    return;
  }
  state.archive.forEach((entry) => {
    const when = entry.startsAt || entry.archivedAt;
    box.append(el('article', { class: 'live-mod-row' },
      el('div', { class: 'live-mod-row-body' },
        el('p', { class: 'live-question-text', text: entry.title || 'Untitled webinar' }),
        el('p', { class: 'live-byline' },
          el('span', { text: when ? formatDateTime(when) : '' }),
          el('span', { text: `${entry.viewers || 0} viewers` }),
          entry.peak ? el('span', { text: `most at once: ${entry.peak}` }) : null)),
      el('div', { class: 'live-mod-row-actions' },
        mini('View report', async () => {
          try {
            const full = await state.store.getArchive(entry.id);
            if (!full) { showAlert('This report could not be found.'); return; }
            showReport({ kicker: 'Past webinar', ...full });
          } catch (error) { showAlert(errorMessage(error)); }
        }, 'is-primary'),
        mini('Delete', () => {
          if (!window.confirm(`Delete the report for "${entry.title || 'Untitled webinar'}"? This cannot be undone.`)) return;
          run(state.store.deleteArchive(entry.id), 'Report deleted.');
        }))));
  });
}

function bindReports() {
  $('mod-report-current').addEventListener('click', () => showReport({
    kicker: ['live', 'break'].includes(state.webinar?.status) ? 'Live now' : 'This webinar',
    webinar: state.webinar,
    attendance: state.attendance,
    stats: state.stats,
    questions: state.questions,
    polls: state.polls,
  }));
  const dialog = $('mod-report');
  dialog.querySelector('.live-report-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
}
