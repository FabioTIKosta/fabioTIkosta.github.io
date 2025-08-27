// ===== Estado global =====
const state = {
  // ordem = array; mais recente no TOPO (unshift). Cada item:
  // { id, title, artist, lyrics, chords, content, createdAt }
  songs: [],
  currentId: null,
  pages: [],
  pageIndex: 0,
  linesPerPage: 16,
  fontPx: 18,
};

const $  = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const sanitize = (s) => (s || '').replace(/\s+/g, ' ').trim();
const uid = () => 'id-' + Math.random().toString(36).slice(2,10);

// ===== Persistência =====
function save(){ localStorage.setItem('songbook_songs', JSON.stringify(state.songs)); }
function load(){
  try{
    const raw = localStorage.getItem('songbook_songs');
    if (raw) {
      state.songs = JSON.parse(raw);
      for (const s of state.songs) if (!s.createdAt) s.createdAt = Date.now();
    }
  } catch(e){ console.error(e); }
}

// ===== Utils =====
function htmlEscape(s){ return (s||'').replace(/[&<>"']/g, m=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m])); }

// ===== Cor por parágrafo (marcador {#RRGGBB}) =====
function parseColorToken(line){
  const m = line.match(/^\{\s*#([0-9a-fA-F]{6})\s*\}\s*(.*)$/);
  if (m) return { color: '#'+m[1].toUpperCase(), text: m[2] };
  return { color: null, text: line };
}
function addColorTokenToSelectedLines(text, start, end, hex){
  const before = text.slice(0, start);
  const sel    = text.slice(start, end);
  const after  = text.slice(end);
  const HEX = '#'+hex.replace('#','').toUpperCase();
  const selLines = sel.split(/\r?\n/).map(line=>{
    if (!line.trim()) return line; // mantém vazias
    const { text } = parseColorToken(line);
    return `{${HEX}} ${text}`;
  });
  return before + selLines.join('\n') + after;
}
function removeColorTokenFromSelectedLines(text, start, end){
  const before = text.slice(0, start);
  const sel    = text.slice(start, end);
  const after  = text.slice(end);
  const selLines = sel.split(/\r?\n/).map(line=>parseColorToken(line).text);
  return before + selLines.join('\n') + after;
}

// ===== ChordPro-lite com cor (para 'content') =====
function renderChordProLineWithColor(rawLine){
  const { color, text: line } = parseColorToken(rawLine);
  let chordLine = '', lyricLine = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] === '[') {
      let j = i + 1, chord = '';
      while (j < line.length && line[j] !== ']') { chord += line[j]; j++; }
      if (j < line.length && line[j] === ']') {
        const pos = lyricLine.length;
        while (chordLine.length < pos) chordLine += ' ';
        chordLine += chord;
        i = j + 1; continue;
      }
    }
    lyricLine += line[i];
    if (chordLine.length < lyricLine.length) chordLine += ' ';
    i++;
  }
  chordLine = chordLine.replace(/\s+$/, '');
  lyricLine = lyricLine.replace(/\s+$/, '');
  const lines = (chordLine.trim().length ? [chordLine, lyricLine] : [lyricLine]);
  return { color, lines };
}

function contentToPagesHTML(content, linesPerPage){
  const rawLines = (content || '').split(/\r?\n/);
  const rendered = [];
  for (const ln of rawLines) {
    if (ln.trim() === '---') { rendered.push('__PAGE_BREAK__'); continue; }
    rendered.push(renderChordProLineWithColor(ln));
  }
  return packToPagesHTML(rendered, linesPerPage);
}

// ===== Letra separada -> páginas HTML com cor =====
function lyricsToPagesHTML(lyrics, linesPerPage){
  const rawLines = (lyrics || '').split(/\r?\n/);
  const rendered = rawLines.map(ln=>{
    if (ln.trim()==='---') return '__PAGE_BREAK__';
    const { color, text } = parseColorToken(ln);
    return { color, lines: [text] };
  });
  return packToPagesHTML(rendered, linesPerPage);
}

// Junta em páginas e produz HTML (com <span style="color">)
function packToPagesHTML(rendered, linesPerPage){
  const pages = [];
  let bucket = [];
  let count = 0;
  for (const item of rendered) {
    if (item === '__PAGE_BREAK__') {
      pages.push(bucketToHTML(bucket));
      bucket = []; count = 0; continue;
    }
    bucket.push(item);
    count += item.lines.length;
    if (count >= linesPerPage) {
      pages.push(bucketToHTML(bucket));
      bucket = []; count = 0;
    }
  }
  if (bucket.length) pages.push(bucketToHTML(bucket));
  return pages.length ? pages : [''];
}
function bucketToHTML(bucket){
  const htmlLines = [];
  for (const it of bucket) {
    for (const line of it.lines) {
      const esc = htmlEscape(line);
      if (it.color) htmlLines.push(`<span style="color:${it.color}">${esc}</span>`);
      else htmlLines.push(esc);
    }
  }
  return htmlLines.join('\n');
}

// ===== Toast Undo =====
let lastUndo = null;
let undoTimer = null;
function showUndo(message, restoreFn) {
  lastUndo = { restore: restoreFn };
  const toast = document.getElementById('undo-toast');
  document.getElementById('undo-msg').textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(undoTimer);
  undoTimer = setTimeout(hideUndo, 6000);
}
function hideUndo() {
  document.getElementById('undo-toast').classList.add('hidden');
  lastUndo = null;
}
function attachUndoButton() {
  const btn = document.getElementById('btn-undo');
  if (!btn.dataset.bound) {
    btn.dataset.bound = '1';
    btn.addEventListener('click', () => {
      if (lastUndo && typeof lastUndo.restore === 'function') lastUndo.restore();
      hideUndo();
    });
  }
}

// ===== Índice + DnD =====
let dragFromIndex = null;
let dragOverEdge  = null;   // 'before' | 'after'

function moveSongTo(from, to){
  if (from === to) return;
  const arr = state.songs;
  if (from < 0 || from >= arr.length) return;
  if (to   < 0 || to   >= arr.length) return;

  const [item] = arr.splice(from, 1);
  arr.splice(to, 0, item);

  // Undo
  const undoFrom = to;
  const undoTo   = from < to ? from : from;
  showUndo(`Música movida: “${item.title}”`, () => {
    const [it] = arr.splice(undoFrom, 1);
    arr.splice(undoTo, 0, it);
    save(); refreshList(); refreshSelect();
  });

  save(); refreshList(); refreshSelect();
}

function refreshList(){
  const ul = $('#song-list'); ul.innerHTML = '';
  const q = (($('#search').value || '').trim().toLowerCase());

  // Mantém ORDEM atual do array; filtra por título
  const visible = state.songs
    .map((s, fullIndex) => ({ s, fullIndex }))
    .filter(o => o.s.title.toLowerCase().includes(q));

  visible.forEach((o, displayIdx) => {
    const s = o.s;
    const li = document.createElement('li');
    li.dataset.fullindex = String(o.fullIndex);
    li.draggable = true;

    const num = document.createElement('div');
    num.className = 'indexnum';
    num.textContent = (displayIdx + 1) + '.'; // numeração visível

    const left = document.createElement('div');
    left.innerHTML = `<b>${s.title}</b><div class="meta">${s.artist || ''}</div>`;

    const actions = document.createElement('div');
    actions.className = 'actions';

    const upBtn   = document.createElement('button'); upBtn.textContent = '↑';
    const downBtn = document.createElement('button'); downBtn.textContent = '↓';
    const openBtn = document.createElement('button'); openBtn.textContent = 'Abrir';
    const editBtn = document.createElement('button'); editBtn.textContent = 'Editar';
    const delBtn  = document.createElement('button'); delBtn.textContent = 'Excluir';

    upBtn.onclick   = () => moveSongTo(o.fullIndex, Math.max(0, o.fullIndex - 1));
    downBtn.onclick = () => moveSongTo(o.fullIndex, Math.min(state.songs.length - 1, o.fullIndex + 1));
    openBtn.onclick = () => openInViewer(s.id);
    editBtn.onclick = () => startEdit(s.id);
    delBtn.onclick  = () => {
      if (confirm('Excluir esta música?')) {
        const arr = state.songs;
        const idx = o.fullIndex;
        const removed = arr.splice(idx, 1)[0];

        // Undo reinserindo no mesmo índice
        showUndo(`Excluída: “${removed.title}”`, () => {
          arr.splice(idx, 0, removed);
          save(); refreshList(); refreshSelect();
        });

        if (state.currentId === s.id) state.currentId = null;
        save(); refreshList(); refreshSelect(); if (!arr.length) clearViewer();
      }
    };

    actions.append(upBtn, downBtn, openBtn, editBtn, delBtn);
    li.append(num, left, actions);
    ul.appendChild(li);

    // ===== DnD handlers com indicador =====
    li.addEventListener('dragstart', (e) => {
      dragFromIndex = Number(li.dataset.fullindex);
      li.classList.add('dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragFromIndex)); } catch {}
    });
    li.addEventListener('dragend', () => {
      li.classList.remove('dragging', 'drop-before', 'drop-after');
      dragFromIndex = null; dragOverEdge = null;
    });
    li.addEventListener('dragover', (e) => {
      e.preventDefault();
      const rect = li.getBoundingClientRect();
      const mid  = rect.top + rect.height/2;
      const before = e.clientY < mid;
      li.classList.toggle('drop-before', before);
      li.classList.toggle('drop-after',  !before);
      dragOverEdge = before ? 'before' : 'after';
    });
    li.addEventListener('dragleave', () => {
      li.classList.remove('drop-before', 'drop-after');
    });
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      li.classList.remove('drop-before', 'drop-after');
      const toBase = Number(li.dataset.fullindex);
      if (!Number.isInteger(dragFromIndex) || !Number.isInteger(toBase) || dragFromIndex === toBase) return;

      // destino final considerando "antes" ou "depois"
      let to = toBase;
      if (dragOverEdge === 'after') to = toBase + 1;

      // ajuste quando arrasta para baixo
      if (dragFromIndex < to) to -= 1;

      moveSongTo(dragFromIndex, to);
      dragFromIndex = null; dragOverEdge = null;
    });
  });
}

// ===== Select do Livro Virtual segue a ordem atual =====
function refreshSelect(){
  const sel = $('#select-song'); sel.innerHTML = '';
  state.songs.forEach(s => {
    const opt = document.createElement('option');
    opt.value = s.id; opt.textContent = s.title;
    sel.appendChild(opt);
  });
  if (state.currentId) sel.value = state.currentId;
}

// ===== CRUD =====
function addSong(title, artist, lyrics, chords, content){
  const song = {
    id: uid(),
    title: sanitize(title),
    artist: sanitize(artist),
    lyrics: lyrics || '',
    chords: chords || '',
    content: content || '',
    createdAt: Date.now()
  };
  // Mais recente no topo
  state.songs.unshift(song);
  save(); refreshList(); refreshSelect();
}
function startEdit(id){
  const s = state.songs.find(x => x.id === id); if (!s) return;
  $('#edit-id').value = s.id;
  $('#title').value   = s.title || '';
  $('#artist').value  = s.artist || '';
  $('#lyrics').value  = s.lyrics || '';
  $('#chords').value  = s.chords || '';
  $('#content').value = s.content || '';
  $('#form-title').textContent = 'Editar música';
  $('#btn-save').classList.add('hidden');
  $('#btn-update').classList.remove('hidden');
  $('#btn-cancel-edit').classList.remove('hidden');
  $('#tab-biblioteca').click();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function cancelEdit(){
  $('#edit-id').value=''; $('#title').value=''; $('#artist').value=''; $('#lyrics').value=''; $('#chords').value=''; $('#content').value='';
  $('#form-title').textContent = 'Cadastrar música';
  $('#btn-save').classList.remove('hidden');
  $('#btn-update').classList.add('hidden');
  $('#btn-cancel-edit').classList.add('hidden');
}
function updateSong(){
  const id = $('#edit-id').value;
  const s = state.songs.find(x => x.id === id); if (!s) return;
  s.title   = sanitize($('#title').value);
  s.artist  = sanitize($('#artist').value);
  s.lyrics  = $('#lyrics').value || '';
  s.chords  = $('#chords').value || '';
  s.content = $('#content').value || '';
  save(); refreshList(); refreshSelect();
  alert('Música atualizada!');
  cancelEdit();
  if (state.currentId === id) openInViewer(id);
}

// ===== Viewer (HTML colorido) =====
function clearViewer(){
  $('#page').innerHTML = '';
  $('#page-info').textContent = 'Página 0/0';
  $('#chords-text').textContent = '(sem cifras separadas para esta música)';
}
function updateChordsPanel(song){
  const txt = (song && song.chords && song.chords.trim()) ? song.chords : '(sem cifras separadas para esta música)';
  $('#chords-text').textContent = txt;
}
function updatePageInfo(){
  $('#page-info').textContent = `Página ${state.pageIndex+1}/${state.pages.length}`;
  $('#jump').min = 1; $('#jump').max = state.pages.length; $('#jump').value = state.pageIndex+1;
}
function showPage(){
  $('#page').innerHTML = state.pages[state.pageIndex] || '';
  updatePageInfo();
}
function openInViewer(id){
  const s = state.songs.find(x => x.id === id); if (!s) return;
  state.currentId = id;
  state.linesPerPage = parseInt($('#lines-per-page').value, 10) || 16;

  // Preferência: lyrics/chords; caso vazios, cair para content (ChordPro)
  if ((s.lyrics && s.lyrics.trim()) || (s.chords && s.chords.trim())) {
    state.pages = lyricsToPagesHTML(s.lyrics || '', state.linesPerPage);
    updateChordsPanel(s);
  } else {
    state.pages = contentToPagesHTML(s.content || '', state.linesPerPage);
    updateChordsPanel({ chords: '' });
  }
  state.pageIndex = 0;
  showPage();
  $('#font-size').dispatchEvent(new Event('input'));
  $('#tab-livro').click();
  refreshSelect();
}
function goto(idx){
  if (!state.pages.length) return;
  state.pageIndex = Math.max(0, Math.min(idx, state.pages.length - 1));
  showPage();
}
function rerenderPages(){
  if (!state.currentId) return;
  const s = state.songs.find(x => x.id === state.currentId);
  state.linesPerPage = parseInt($('#lines-per-page').value, 10) || 16;
  if ((s.lyrics && s.lyrics.trim()) || (s.chords && s.chords.trim())) {
    state.pages = lyricsToPagesHTML(s.lyrics || '', state.linesPerPage);
  } else {
    state.pages = contentToPagesHTML(s.content || '', state.linesPerPage);
  }
  state.pageIndex = Math.min(state.pageIndex, state.pages.length - 1);
  showPage();
}

// ===== Navegação (teclado/gestos) =====
function nextSongId(delta){
  if (!state.currentId || !state.songs.length) return null;
  const order = state.songs.map(s => s.id); // ordem atual do índice
  const i = order.indexOf(state.currentId);
  const j = i + delta;
  if (j < 0 || j >= order.length) return null;
  return order[j];
}
function handleKey(e){
  if (!$('#livro').classList.contains('active')) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown'){ e.preventDefault(); goto(state.pageIndex + 1); }
  else if (e.key === 'ArrowLeft'  || e.key === 'PageUp'){ e.preventDefault(); goto(state.pageIndex - 1); }
  else if (e.key === 'ArrowDown'){ e.preventDefault(); const id = nextSongId(1);  if (id) openInViewer(id); }
  else if (e.key === 'ArrowUp'){   e.preventDefault(); const id = nextSongId(-1); if (id) openInViewer(id); }
}
let touchStartX=0, touchStartY=0, touchTime=0;
function onTouchStart(ev){ const t=ev.changedTouches?ev.changedTouches[0]:ev; touchStartX=t.clientX; touchStartY=t.clientY; touchTime=Date.now(); }
function onTouchEnd(ev){
  const t=ev.changedTouches?ev.changedTouches[0]:ev;
  const dx=t.clientX-touchStartX, dy=t.clientY-touchStartY;
  const adx=Math.abs(dx), ady=Math.abs(dy), dt=Date.now()-touchTime;
  const SW=40;
  if (adx>ady && adx>SW){ if(dx<0) goto(state.pageIndex+1); else goto(state.pageIndex-1); return; }
  if (ady>adx && ady>SW){ const id = dy<0? nextSongId(1): nextSongId(-1); if(id) openInViewer(id); return; }
  if (dt<300){
    const pg = $('#page'); const rect = pg.getBoundingClientRect();
    const mid = rect.left + rect.width/2;
    if (t.clientX >= mid) goto(state.pageIndex+1); else goto(state.pageIndex-1);
  }
}

// ===== Boot =====
window.addEventListener('DOMContentLoaded', () => {
  // Tabs
  $('#tab-biblioteca').addEventListener('click', () => {
    $('#tab-biblioteca').classList.add('active');
    $('#tab-livro').classList.remove('active');
    $('#biblioteca').classList.add('active');
    $('#livro').classList.remove('active');
  });
  $('#tab-livro').addEventListener('click', () => {
    $('#tab-livro').classList.add('active');
    $('#tab-biblioteca').classList.remove('active');
    $('#livro').classList.add('active');
    $('#biblioteca').classList.remove('active');
  });

  // Load inicial
  load();
  refreshList();
  refreshSelect();

  // Cadastro / Edição
  $('#btn-save').addEventListener('click', () => {
    const title = $('#title').value;
    if (!sanitize(title)) { alert('Informe um título.'); return; }
    addSong(
      title,
      $('#artist').value,
      $('#lyrics').value,
      $('#chords').value,
      $('#content').value
    );
    $('#title').value=''; $('#artist').value=''; $('#lyrics').value=''; $('#chords').value=''; $('#content').value='';
    alert('Música salva! Ela aparecerá no índice.');
  });
  $('#btn-update').addEventListener('click', updateSong);
  $('#btn-cancel-edit').addEventListener('click', cancelEdit);
  $('#btn-clear').addEventListener('click', () => {
    $('#title').value=''; $('#artist').value=''; $('#lyrics').value=''; $('#chords').value=''; $('#content').value='';
  });

  // Paleta de cores (letra)
  $('#btn-apply-color').addEventListener('click', () => {
    const ta = $('#lyrics');
    const hex = ($('#line-color').value || '#ffcc00');
    const start = ta.selectionStart, end = ta.selectionEnd;
    ta.value = addColorTokenToSelectedLines(ta.value, start, end, hex);
  });
  $('#btn-clear-color').addEventListener('click', () => {
    const ta = $('#lyrics');
    const start = ta.selectionStart, end = ta.selectionEnd;
    ta.value = removeColorTokenFromSelectedLines(ta.value, start, end);
  });

  // Índice / Importação / Exportação
  $('#search').addEventListener('input', refreshList);
  $('#btn-export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.songs, null, 2)], {type:'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'songbook_export.json'; a.click();
    URL.revokeObjectURL(url);
  });
  $('#file-import').addEventListener('change', (ev) => {
    const file = ev.target.files[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const arr = JSON.parse(reader.result);
        if (!Array.isArray(arr)) throw new Error('JSON inválido.');
        const existingByTitle = new Map(state.songs.map(s => [s.title.toLowerCase(), s]));
        for (const s of arr) {
          const key = (s.title || '').toLowerCase();
          if (existingByTitle.has(key)) {
            const dst = existingByTitle.get(key);
            dst.artist  = s.artist  ?? dst.artist;
            dst.lyrics  = s.lyrics  ?? dst.lyrics;
            dst.chords  = s.chords  ?? dst.chords;
            dst.content = s.content ?? dst.content;
          } else {
            state.songs.unshift({
              id: uid(),
              title: s.title || 'Sem título',
              artist: s.artist || '',
              lyrics: s.lyrics || '',
              chords: s.chords || '',
              content: s.content || '',
              createdAt: s.createdAt || Date.now()
            });
          }
        }
        save(); refreshList(); refreshSelect();
        alert('Importação concluída!');
      } catch (e) { alert('Falha ao importar: ' + e.message); }
    };
    reader.readAsText(file, 'utf-8');
  });
  $('#btn-reset').addEventListener('click', () => {
    if (confirm('Isto apagará todas as músicas salvas no navegador. Continuar?')) {
      state.songs = []; save(); refreshList(); refreshSelect(); clearViewer();
    }
  });

  // Viewer
  $('#select-song').addEventListener('change', (e) => openInViewer(e.target.value));
  $('#prev').addEventListener('click', () => goto(state.pageIndex - 1));
  $('#next').addEventListener('click', () => goto(state.pageIndex + 1));
  $('#btn-jump').addEventListener('click', () => {
    const n = parseInt($('#jump').value, 10);
    if (!Number.isFinite(n)) return;
    goto(n - 1);
  });
  $('#btn-indice').addEventListener('click', () => $('#tab-biblioteca').click());
  $('#lines-per-page').addEventListener('change', rerenderPages);
  $('#font-size').addEventListener('input', (e) => {
    $('#page').style.fontSize = (parseInt(e.target.value, 10) || 18) + 'px';
  });
  $('#btn-palco').addEventListener('click', () => {
    try { document.documentElement.requestFullscreen(); } catch {}
    $('#font-size').value = 24;
    $('#font-size').dispatchEvent(new Event('input'));
  });
  $('#btn-edit-current').addEventListener('click', () => {
    if (!state.currentId) return; startEdit(state.currentId);
  });

  // Teclado e touch
  document.addEventListener('keydown', handleKey);
  const pg = $('#page');
  pg.addEventListener('touchstart', onTouchStart, { passive: true });
  pg.addEventListener('touchend', onTouchEnd, { passive: true });
  pg.addEventListener('click', (ev) => {
    const rect = pg.getBoundingClientRect();
    const mid = rect.left + rect.width/2;
    if (ev.clientX >= mid) goto(state.pageIndex + 1); else goto(state.pageIndex - 1);
  });

  // Toast
  attachUndoButton();
});
