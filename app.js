// ===== Genius Space — App Logic =====
// Configuration is loaded from config.js

const API_URL = `https://api.github.com/users/${GITHUB_USER}/repos?sort=${DISPLAY_SETTINGS.sortBy}&per_page=${DISPLAY_SETTINGS.perPage}`;
const DEFAULT_TITLE = document.title;
const ROUTE_PREFIX = '#/articles/';

const state = {
  status: 'loading',   // 'loading' | 'ready' | 'error'
  repos: [],
  lang: 'all',
  sort: 'latest',      // 'latest' | 'popular' | 'name'
  query: '',
  view: null,          // 'list' | 'post'
  listScroll: 0,
  cameFromList: false,
};

const readmeCache = new Map();
const cardCache = new Map();      // repo.id -> grid card element (kept to avoid reloading iframe previews)
const featuredCache = new Map();  // repo.id -> featured card element

const $ = (id) => document.getElementById(id);
const listView = $('listView');
const postView = $('postView');

// ===== Language Colors =====
const langColors = {
  JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5',
  HTML: '#e34c26', CSS: '#563d7c', Shell: '#89e051', Rust: '#dea584',
  Go: '#00ADD8', Java: '#b07219', 'C++': '#f34b7d', C: '#555555',
  'C#': '#178600', PHP: '#4F5D95', Ruby: '#701516', Swift: '#F05138',
  Kotlin: '#A97BFF', Dart: '#00B4AB', Vue: '#41b883', Svelte: '#ff3e00',
  Lua: '#000080', SCSS: '#c6538c', Dockerfile: '#384d54',
  Nix: '#7e7eff', Jupyter: '#DA5B0B', Makefile: '#427819',
  PowerShell: '#012456', Batchfile: '#C1F12E',
};

// ===== Helpers =====
function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const icon = (name, cls = '') => `<span class="msr ${cls}" aria-hidden="true">${name}</span>`;
const ghIcon = '<svg class="gh-mark" viewBox="0 0 16 16" aria-hidden="true"><use href="#gh"/></svg>';

function avatarUrl(url, size) {
  try { const u = new URL(url); u.searchParams.set('s', size); return u.href; } catch { return url; }
}

const postHref = (repo) => ROUTE_PREFIX + encodeURIComponent(repo.name);
const pagesUrl = (repo) => repo.has_pages ? `https://${GITHUB_USER.toLowerCase()}.github.io/${repo.name}/` : null;

// The project's site: the repo's "Website" field, falling back to its GitHub Pages URL
function siteUrl(repo) {
  const hp = (repo.homepage || '').trim();
  if (hp) return /^https?:\/\//i.test(hp) ? hp : `https://${hp}`;
  return pagesUrl(repo);
}

function fmtDate(iso) {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
function fmtRelative(iso) {
  const days = Math.round((new Date(iso) - Date.now()) / 86400000);
  if (days > -1) return 'Today';
  if (days > -7) return rtf.format(days, 'day');
  if (days > -30) return rtf.format(Math.round(days / 7), 'week');
  return fmtDate(iso);
}

function hashAngle(str) {
  let h = 0;
  for (const ch of str) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}

function langTag(repo) {
  if (!repo.language) return '';
  const color = langColors[repo.language] || '#888';
  return `<span class="lang-tag"><span class="lang-dot" style="background:${color}"></span>${esc(repo.language)}</span>`;
}

function statsHTML(repo) {
  let html = '';
  if (repo.stargazers_count > 0) html += `<span class="stat" title="Stars">${icon('star', 'fill')}${repo.stargazers_count}</span>`;
  if (repo.forks_count > 0) html += `<span class="stat" title="Forks">${icon('call_split')}${repo.forks_count}</span>`;
  return html;
}

// ===== Cover images from README =====
// Repos without a GitHub Pages site use the first (non-badge) image of their README.
// Fetched from raw.githubusercontent.com (no API rate limit) and cached until the next push.
const BADGE_RE = /shields\.io|badgen\.net|badge|\/workflows\/|codecov\.io|travis-ci|komarev\.com|ko-fi\.com|buymeacoffee/i;
const coverPromises = new Map();

function resolveMdImage(url, repo) {
  const branch = repo.default_branch || 'main';
  const rawBase = `https://raw.githubusercontent.com/${repo.full_name}/${branch}/`;
  if (url.startsWith('//')) return 'https:' + url;
  if (/^https?:/i.test(url)) {
    // github.com/<owner>/<repo>/blob/<branch>/img.png → raw file
    return url.replace(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\//i, 'https://github.com/$1/raw/');
  }
  if (url.startsWith('/')) return rawBase + url.slice(1); // repo-root relative
  try { return new URL(url, rawBase).href; } catch { return null; }
}

function firstReadmeImage(md, repo) {
  md = md.replace(/```[\s\S]*?```/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const re = /!\[[^\]]*\]\(\s*<?([^)\s>]+)[^)]*\)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
  for (const m of md.matchAll(re)) {
    const url = (m[1] || m[2] || '').trim();
    if (!url || BADGE_RE.test(url)) continue;
    const abs = resolveMdImage(url, repo);
    if (abs) return abs;
  }
  return null;
}

function getReadmeImage(repo) {
  if (coverPromises.has(repo.full_name)) return coverPromises.get(repo.full_name);
  const key = `gs-cover:${repo.full_name}@${repo.pushed_at}`;

  const promise = (async () => {
    try {
      const stored = localStorage.getItem(key);
      if (stored !== null) return stored || null;
    } catch { /* storage unavailable */ }

    const branch = repo.default_branch || 'main';
    try {
      for (const name of ['README.md', 'readme.md', 'Readme.md', 'README.MD']) {
        const res = await fetch(`https://raw.githubusercontent.com/${repo.full_name}/${branch}/${name}`);
        if (!res.ok) continue;
        const url = firstReadmeImage(await res.text(), repo);
        try { localStorage.setItem(key, url || ''); } catch { /* ignore */ }
        return url;
      }
      try { localStorage.setItem(key, ''); } catch { /* ignore */ }
    } catch (err) {
      console.warn('README cover lookup failed for', repo.full_name, err);
    }
    return null;
  })();

  coverPromises.set(repo.full_name, promise);
  return promise;
}

// Swap a generated cover for the README image once it has loaded
function hydrateCover(cover, repo) {
  if (!cover || !cover.classList.contains('art')) return;
  getReadmeImage(repo).then(url => {
    if (!url) return;
    const img = new Image();
    img.className = 'cover-img';
    img.alt = '';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      const ratio = img.naturalWidth / img.naturalHeight;
      // Screenshots/banners fill the frame; logos and odd shapes are shown whole
      img.classList.add(ratio > 1.3 && ratio < 2.4 ? 'fill' : 'fit');
      cover.classList.add('has-img');
      cover.appendChild(img);
    };
    img.src = url;
  });
}

function coverHTML(repo, extraClass = '') {
  const url = pagesUrl(repo);
  if (url) {
    return `
      <div class="post-cover ${extraClass}">
        <iframe src="${esc(url)}" loading="lazy" sandbox="allow-scripts allow-same-origin" scrolling="no"
                tabindex="-1" aria-hidden="true" title="${esc(repo.name)} preview"></iframe>
      </div>`;
  }
  return `
    <div class="post-cover art ${extraClass}" style="--angle:${hashAngle(repo.name)}deg">
      ${icon('code')}
      <span class="cover-name">${esc(repo.full_name)}</span>
    </div>`;
}

// ===== Fetch Repos =====
async function fetchRepos() {
  state.status = 'loading';
  $('errorState').classList.add('hidden');
  renderSkeletons();

  try {
    const res = await fetch(API_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let repos = await res.json();

    // Filter out forks if configured
    if (!DISPLAY_SETTINGS.showForks) {
      repos = repos.filter(r => !r.fork);
    }

    // Filter by allowed repos if specified
    if (ALLOWED_REPOS.length > 0) {
      const allowedList = ALLOWED_REPOS.map(name => name.trim().toLowerCase());
      repos = repos.filter(r => allowedList.includes(r.name.toLowerCase()));
    }

    state.repos = repos;
    state.status = 'ready';
    cardCache.clear();
    featuredCache.clear();
    updateStats();
    buildLangFilters();
    renderList();
  } catch (err) {
    console.error('Failed to fetch repos:', err);
    state.status = 'error';
    $('postGrid').innerHTML = '';
    $('featured').innerHTML = '';
    $('sectionTitle').parentElement.classList.add('hidden');
    $('errorState').classList.remove('hidden');
  }

  if (state.view === 'post') route();
}

function skeletonCard() {
  return `
    <div class="post-card skeleton-card" aria-hidden="true">
      <div class="post-cover sk"></div>
      <div class="post-content">
        <div class="sk sk-line" style="width:40%"></div>
        <div class="sk sk-title"></div>
        <div class="sk sk-line"></div>
        <div class="sk sk-line" style="width:85%"></div>
      </div>
    </div>`;
}

function renderSkeletons() {
  $('featured').innerHTML = '';
  $('sectionTitle').parentElement.classList.remove('hidden');
  $('postGrid').innerHTML = skeletonCard().repeat(6);
}

// ===== Stats =====
function updateStats() {
  $('repoCount').textContent = state.repos.length;
  $('starCount').textContent = state.repos.reduce((s, r) => s + (r.stargazers_count || 0), 0);
  $('langCount').textContent = new Set(state.repos.map(r => r.language).filter(Boolean)).size;
}

// ===== Language Filters =====
function buildLangFilters() {
  const container = $('langFilters');
  const langs = {};
  state.repos.forEach(r => {
    if (r.language) langs[r.language] = (langs[r.language] || 0) + 1;
  });
  const sorted = Object.entries(langs).sort((a, b) => b[1] - a[1]);

  const chip = (lang, label, count) => `
    <button class="chip ripple${state.lang === lang ? ' active' : ''}" data-lang="${esc(lang)}" aria-pressed="${state.lang === lang}">
      ${icon('check', 'chip-check')}
      ${lang !== 'all' ? `<span class="lang-dot" style="background:${langColors[lang] || '#888'}"></span>` : ''}
      ${esc(label)} <span class="chip-count">${count}</span>
    </button>`;

  container.innerHTML = chip('all', 'All', state.repos.length) +
    sorted.map(([lang, count]) => chip(lang, lang, count)).join('');
}

$('langFilters').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  state.lang = chip.dataset.lang;
  $('langFilters').querySelectorAll('.chip').forEach(c => {
    const on = c === chip;
    c.classList.toggle('active', on);
    c.setAttribute('aria-pressed', on);
  });
  renderList();
});

// ===== Sorting =====
$('sortGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-sort]');
  if (!btn) return;
  state.sort = btn.dataset.sort;
  $('sortGroup').querySelectorAll('button').forEach(b => {
    const on = b === btn;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on);
  });
  renderList();
});

// ===== Search =====
const searchInput = $('searchInput');
searchInput.addEventListener('input', () => {
  state.query = searchInput.value.trim().toLowerCase();
  $('clearSearch').hidden = !searchInput.value;
  renderList();
});
$('clearSearch').addEventListener('click', () => {
  searchInput.value = '';
  state.query = '';
  $('clearSearch').hidden = true;
  searchInput.focus();
  renderList();
});

function setSearch(text) {
  searchInput.value = text;
  state.query = text.trim().toLowerCase();
  $('clearSearch').hidden = !text;
}

// ===== Blog index =====
function getVisibleRepos() {
  let list = state.repos.slice();
  if (state.lang !== 'all') list = list.filter(r => r.language === state.lang);
  if (state.query) {
    const q = state.query;
    list = list.filter(r =>
      (r.name || '').toLowerCase().includes(q) ||
      (r.description || '').toLowerCase().includes(q) ||
      (r.language || '').toLowerCase().includes(q) ||
      (r.topics || []).some(t => t.includes(q))
    );
  }
  if (state.sort === 'popular') {
    list.sort((a, b) => (b.stargazers_count - a.stargazers_count) || (new Date(b.pushed_at) - new Date(a.pushed_at)));
  } else if (state.sort === 'name') {
    list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }
  // 'latest' keeps the API order (configured by DISPLAY_SETTINGS.sortBy)
  return list;
}

function renderList() {
  if (state.status !== 'ready') return;

  const grid = $('postGrid');
  const featuredEl = $('featured');
  const list = getVisibleRepos();
  const showFeatured = !state.query && state.lang === 'all' && list.length > 1;
  const featured = showFeatured ? list[0] : null;
  const rest = featured ? list.slice(1) : list;

  // Featured
  const currentFeatured = featuredEl.firstElementChild;
  if (!featured) {
    featuredEl.innerHTML = '';
  } else if (!currentFeatured || currentFeatured.dataset.id !== String(featured.id)) {
    let el = featuredCache.get(featured.id);
    if (!el) { el = createPostCard(featured, { featured: true }); featuredCache.set(featured.id, el); }
    featuredEl.replaceChildren(el);
  }

  // Grid — reuse existing card nodes; just show/hide and reorder
  grid.querySelectorAll('.skeleton-card').forEach(n => n.remove());
  const visibleIds = new Set(rest.map(r => r.id));
  rest.forEach((repo, i) => {
    let card = cardCache.get(repo.id);
    if (!card) {
      card = createPostCard(repo);
      card.style.animationDelay = `${Math.min(i, 8) * 0.05}s`;
      cardCache.set(repo.id, card);
      grid.appendChild(card);
    }
    card.hidden = false;
    card.style.order = i;
  });
  cardCache.forEach((card, id) => { if (!visibleIds.has(id)) card.hidden = true; });

  // Headings & states
  const titles = { latest: 'Latest articles', popular: 'Most popular', name: 'All articles A–Z' };
  let title = titles[state.sort];
  if (state.query) title = 'Search results';
  else if (state.lang !== 'all') title = `${state.lang} articles`;
  $('sectionTitle').textContent = featured && state.sort !== 'latest' ? 'More articles' : title;
  $('sectionCount').textContent = `${list.length} ${list.length === 1 ? 'article' : 'articles'}`;
  $('sectionTitle').parentElement.classList.toggle('hidden', list.length === 0);
  $('emptyState').classList.toggle('hidden', list.length > 0);
}

// ===== Article card =====
function createPostCard(repo, { featured = false } = {}) {
  const card = document.createElement('article');
  card.className = `post-card ripple enter${featured ? ' featured' : ''}`;
  card.dataset.id = repo.id;
  const site = siteUrl(repo);
  card.addEventListener('animationend', () => card.classList.remove('enter'), { once: true });

  const topics = (repo.topics || []).slice(0, featured ? 5 : 3);
  const owner = repo.owner || { login: GITHUB_USER, avatar_url: '' };

  card.innerHTML = `
    ${coverHTML(repo)}
    <div class="post-content">
      ${featured ? `<span class="featured-label">${icon('auto_awesome')} Featured</span>` : ''}
      <div class="post-overline">
        ${langTag(repo)}
        ${repo.language ? '<span class="dot-sep"></span>' : ''}
        <time datetime="${esc(repo.updated_at)}" title="Updated ${esc(fmtDate(repo.updated_at))}">${esc(fmtRelative(repo.updated_at))}</time>
      </div>
      <h3 class="post-title"><a class="card-link" href="${postHref(repo)}">${esc(repo.name)}</a></h3>
      <p class="post-excerpt">${esc(repo.description || 'No description provided.')}</p>
      ${topics.length ? `<div class="tags">${topics.map(t => `<span class="tag">#${esc(t)}</span>`).join('')}</div>` : ''}
      <div class="post-footer">
        <span class="author">
          ${owner.avatar_url ? `<img class="avatar" src="${esc(avatarUrl(owner.avatar_url, 64))}" alt="" loading="lazy">` : ''}
          <span>${esc(owner.login)}</span>
        </span>
        <span class="post-footer-end">
          ${featured
            ? `<span class="read-more">Read article ${icon('arrow_forward')}</span>`
            : `<span class="post-stats">${statsHTML(repo)}</span>`}
          ${site ? `<a class="btn text sm ripple site-link" href="${esc(site)}" target="_blank" rel="noopener" title="${esc(site)}">${icon('open_in_new')} Visit site</a>` : ''}
        </span>
      </div>
    </div>`;
  hydrateCover(card.querySelector('.post-cover'), repo);
  return card;
}

// ===== Article page =====
function renderArticleState(iconName, title, text, withRetry = false) {
  postView.innerHTML = `
    <div class="post-page">
      <a class="btn text ripple back-btn" href="#/">${icon('arrow_back')} All articles</a>
      <div class="state-msg">
        ${icon(iconName)}
        <h3>${esc(title)}</h3>
        <p>${esc(text)}</p>
        ${withRetry ? `<button class="btn filled ripple" data-action="retry">${icon('refresh')} Retry</button>` : ''}
      </div>
    </div>`;
}

function renderArticle(repo) {
  const url = siteUrl(repo);
  const owner = repo.owner || { login: GITHUB_USER, avatar_url: '' };
  const topics = repo.topics || [];
  const others = state.repos.filter(r => r.id !== repo.id).slice(0, 3);

  postView.innerHTML = `
    <div class="post-page">
      <div class="post-narrow">
        <a class="btn text ripple back-btn" href="#/" data-action="back">${icon('arrow_back')} All articles</a>
        <header class="post-header">
          ${repo.language ? `<div class="post-overline">${langTag(repo)}</div>` : ''}
          <h1 class="post-page-title">${esc(repo.name)}</h1>
          <p class="post-lede">${esc(repo.description || 'No description provided.')}</p>
          <div class="byline">
            <div class="byline-author">
              ${owner.avatar_url ? `<img class="avatar" src="${esc(avatarUrl(owner.avatar_url, 96))}" alt="">` : ''}
              <div>
                <div class="byline-name">${esc(owner.login)}</div>
                <div class="byline-meta">
                  Published <time datetime="${esc(repo.created_at)}">${esc(fmtDate(repo.created_at))}</time>
                  · Updated <time datetime="${esc(repo.updated_at)}">${esc(fmtDate(repo.updated_at))}</time>
                  <span id="readTime"></span>
                </div>
              </div>
            </div>
            <span class="post-stats">${statsHTML(repo)}</span>
          </div>
          <div class="post-actions">
            ${url ? `<a class="btn filled ripple" href="${esc(url)}" target="_blank" rel="noopener">${icon('open_in_new')} Visit site</a>` : ''}
            <a class="btn ${url ? 'outlined' : 'filled'} ripple" href="${esc(repo.html_url)}" target="_blank" rel="noopener">${ghIcon} View source</a>
          </div>
        </header>
      </div>

      ${pagesUrl(repo) ? coverHTML(repo, 'post-hero-cover') : ''}

      <div class="post-narrow">
        <div class="post-body" id="readme" data-repo="${esc(repo.full_name)}">
          <div class="sk sk-title" style="width:45%"></div>
          <div class="sk sk-line"></div><div class="sk sk-line"></div><div class="sk sk-line" style="width:75%"></div>
          <div class="sk sk-line" style="margin-top:24px"></div><div class="sk sk-line" style="width:90%"></div>
        </div>
        ${topics.length ? `
          <div class="post-tags">
            ${icon('sell')}
            ${topics.map(t => `<a class="tag" href="#/" data-tag="${esc(t)}">#${esc(t)}</a>`).join('')}
          </div>` : ''}
      </div>

      ${others.length ? `
        <section class="more-section">
          <div class="section-head">
            <h2 class="section-title">More from Genius Space</h2>
            <a class="btn text ripple" href="#/">See all ${icon('arrow_forward')}</a>
          </div>
          <div class="post-grid" id="moreGrid"></div>
        </section>` : ''}
    </div>`;

  const moreGrid = postView.querySelector('#moreGrid');
  if (moreGrid) others.forEach(r => moreGrid.appendChild(createPostCard(r)));

  loadReadme(repo);
}

async function loadReadme(repo) {
  const el = $('readme');
  let html = readmeCache.get(repo.full_name);

  try {
    if (html === undefined) {
      const res = await fetch(`https://api.github.com/repos/${repo.full_name}/readme`, {
        headers: { Accept: 'application/vnd.github.html+json' },
      });
      if (res.status === 404) html = null;
      else if (!res.ok) throw new Error(`HTTP ${res.status}`);
      else html = await res.text();
      readmeCache.set(repo.full_name, html);
    }
  } catch (err) {
    console.error('Failed to load README:', err);
    if (el.isConnected) {
      el.innerHTML = `<div class="readme-msg">${icon('error')}<div>Couldn't load this article right now — the GitHub API might be rate-limited.
        You can <a href="${esc(repo.html_url)}#readme" target="_blank" rel="noopener">read it on GitHub</a> instead.</div></div>`;
    }
    return;
  }

  // The user may have navigated away while we were fetching
  if (!el.isConnected || el.dataset.repo !== repo.full_name) return;

  if (!html) {
    el.innerHTML = `<div class="readme-msg">${icon('auto_stories')}<div>This project doesn't have a write-up yet.
      Have a look at the <a href="${esc(repo.html_url)}" target="_blank" rel="noopener">source on GitHub</a>.</div></div>`;
    return;
  }

  el.replaceChildren(buildReadme(html, repo));
  const words = el.textContent.trim().split(/\s+/).length;
  $('readTime').textContent = ` · ${Math.max(1, Math.round(words / 200))} min read`;
}

function resolveUrl(url, base) {
  if (!url) return url;
  if (/^(https?:|mailto:|data:)/i.test(url)) return url;
  if (url.startsWith('//')) return 'https:' + url;
  if (url.startsWith('/')) return 'https://github.com' + url;
  try { return new URL(url, base).href; } catch { return url; }
}

// Turn GitHub's rendered README HTML into a safe, self-contained fragment
function buildReadme(html, repo) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const root = doc.querySelector('article.markdown-body') || doc.body;
  const branch = repo.default_branch || 'main';
  const rawBase = `https://raw.githubusercontent.com/${repo.full_name}/${branch}/`;
  const blobBase = `https://github.com/${repo.full_name}/blob/${branch}/`;

  root.querySelectorAll('script, style, iframe, object, embed, form, link, meta, base').forEach(n => n.remove());
  root.querySelectorAll('*').forEach(node => {
    [...node.attributes].forEach(a => { if (/^on/i.test(a.name)) node.removeAttribute(a.name); });
  });

  // Images
  root.querySelectorAll('img').forEach(img => {
    img.setAttribute('src', resolveUrl(img.getAttribute('src'), rawBase));
    img.setAttribute('loading', 'lazy');
    img.removeAttribute('data-canonical-src');
  });
  root.querySelectorAll('source[srcset]').forEach(src => {
    const set = src.getAttribute('srcset').split(',').map(part => {
      const [u, ...d] = part.trim().split(/\s+/);
      return [resolveUrl(u, rawBase), ...d].join(' ');
    });
    src.setAttribute('srcset', set.join(', '));
  });

  // Links
  // Heading permalinks: keep their id on the heading, drop the icon link
  root.querySelectorAll('a.anchor').forEach(a => {
    const heading = a.closest('h1, h2, h3, h4, h5, h6') ||
      a.closest('.markdown-heading')?.querySelector('h1, h2, h3, h4, h5, h6');
    if (a.id && heading && !heading.id) heading.id = a.id;
    a.remove();
  });
  root.querySelectorAll('a[href]').forEach(a => {
    const href = a.getAttribute('href');
    if (href.startsWith('#')) return; // in-page anchor, handled on click
    const abs = resolveUrl(href, blobBase);
    if (!/^(https?:|mailto:)/i.test(abs)) { a.removeAttribute('href'); return; }
    a.setAttribute('href', abs);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });

  // Drop a leading H1 that just repeats the repo name (the page already has a title)
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const firstH1 = root.querySelector('h1');
  if (firstH1 && norm(firstH1.textContent) === norm(repo.name)) {
    (firstH1.closest('.markdown-heading') || firstH1).remove();
  }

  // Code blocks get a copy button
  root.querySelectorAll('pre').forEach(pre => {
    const wrap = doc.createElement('div');
    wrap.className = 'code-block';
    pre.replaceWith(wrap);
    wrap.appendChild(pre);
    const btn = doc.createElement('button');
    btn.className = 'icon-btn sm ripple copy-btn';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Copy code');
    btn.dataset.action = 'copy';
    btn.innerHTML = icon('content_copy');
    wrap.appendChild(btn);
  });

  const frag = document.createDocumentFragment();
  [...root.childNodes].forEach(n => frag.appendChild(document.importNode(n, true)));
  return frag;
}

// Article page interactions
postView.addEventListener('click', async (e) => {
  const target = e.target.closest('a, button');
  if (!target) return;

  // Back: return to the list at the same scroll position when we came from it
  if (target.dataset.action === 'back' && state.cameFromList) {
    e.preventDefault();
    history.back();
    return;
  }

  if (target.dataset.action === 'retry') {
    fetchRepos();
    return;
  }

  // Tag → search the blog for it
  if (target.dataset.tag) {
    setSearch(target.dataset.tag);
    state.lang = 'all';
    state.listScroll = 0;
    buildLangFilters();
    return; // href="#/" navigates to the list, which re-renders with the new search
  }

  if (target.dataset.action === 'copy') {
    const code = target.parentElement.querySelector('pre')?.innerText || '';
    try {
      await navigator.clipboard.writeText(code);
      target.classList.add('copied');
      target.querySelector('.msr').textContent = 'check';
      setTimeout(() => {
        target.classList.remove('copied');
        target.querySelector('.msr').textContent = 'content_copy';
      }, 1500);
    } catch { /* clipboard unavailable */ }
    return;
  }

  // In-page README anchors (#installation etc.) — don't let them hit the router
  const href = target.getAttribute('href');
  if (target.tagName === 'A' && href && href.startsWith('#') && !href.startsWith('#/')) {
    e.preventDefault();
    const id = decodeURIComponent(href.slice(1));
    const dest = document.getElementById('user-content-' + id) || document.getElementById(id);
    dest?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});

// ===== Router =====
function showList() {
  const fromPost = state.view === 'post';
  state.view = 'list';
  postView.hidden = true;
  postView.innerHTML = '';
  listView.hidden = false;
  document.title = DEFAULT_TITLE;
  if (fromPost) {
    renderList();
    requestAnimationFrame(() => window.scrollTo(0, state.listScroll));
  }
}

function showArticle(name) {
  if (state.view === 'list') state.listScroll = window.scrollY;
  const fromList = state.view === 'list';
  state.view = 'post';
  listView.hidden = true;
  postView.hidden = false;

  if (state.status === 'loading') {
    postView.innerHTML = `<div class="post-page"><div class="post-narrow">
      <div class="sk sk-title" style="height:48px;width:60%;margin-top:64px"></div>
      <div class="sk sk-line"></div><div class="sk sk-line" style="width:80%"></div></div></div>`;
    return;
  }
  if (state.status === 'error') {
    renderArticleState('error', "Couldn't load this article", 'The GitHub API might be rate-limited. Try again in a moment.', true);
    return;
  }

  const repo = state.repos.find(r => r.name.toLowerCase() === name.toLowerCase());
  if (!repo) {
    renderArticleState('search_off', 'Article not found', `There's no article called “${name}”.`);
    document.title = DEFAULT_TITLE;
    return;
  }

  state.cameFromList = fromList;
  document.title = `${repo.name} — Genius Space`;
  renderArticle(repo);
  window.scrollTo(0, 0);
}

function route() {
  const hash = location.hash;
  if (hash.startsWith(ROUTE_PREFIX)) {
    showArticle(decodeURIComponent(hash.slice(ROUTE_PREFIX.length)));
  } else {
    showList();
  }
}

window.addEventListener('hashchange', route);
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

$('logoLink').addEventListener('click', (e) => {
  if (state.view === 'list') {
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
});
$('retryBtn').addEventListener('click', fetchRepos);

// ===== Ripple =====
document.addEventListener('pointerdown', (e) => {
  const host = e.target.closest('.ripple');
  if (!host || e.button !== 0) return;
  const rect = host.getBoundingClientRect();
  const size = Math.hypot(rect.width, rect.height) * 2;
  const wave = document.createElement('span');
  wave.className = 'ripple-wave';
  wave.style.width = wave.style.height = `${size}px`;
  wave.style.left = `${e.clientX - rect.left - size / 2}px`;
  wave.style.top = `${e.clientY - rect.top - size / 2}px`;
  host.appendChild(wave);
  wave.addEventListener('animationend', () => wave.remove());
});

// ===== App bar elevation & FAB =====
const appBar = $('appBar');
const fab = $('fab');
function onScroll() {
  appBar.classList.toggle('scrolled', window.scrollY > 4);
  fab.classList.toggle('show', window.scrollY > 600);
}
window.addEventListener('scroll', onScroll, { passive: true });
fab.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

// ===== Footer Year =====
$('footerCopy').innerHTML = `&copy; ${new Date().getFullYear()} NUCL3ARN30N &amp; friends`;

// ===== PWA Install =====
let deferredPrompt;
const installBtn = $('installBtn');

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  installBtn.hidden = false;
});

installBtn.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  const { outcome } = await deferredPrompt.userChoice;
  console.log(`[PWA] User ${outcome} the install prompt`);
  deferredPrompt = null;
  installBtn.hidden = true;
});

window.addEventListener('appinstalled', () => {
  installBtn.hidden = true;
  deferredPrompt = null;
});

// ===== Service Worker Registration =====
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then((registration) => console.log('Service Worker registered:', registration.scope))
      .catch((error) => console.log('Service Worker registration failed:', error));
  });
}

// ===== Init =====
route();
onScroll();
fetchRepos();
