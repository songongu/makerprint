// ===== Stan aplikacji =====
const state = {
  file:     null,
  material: 'PLA',
  quality:  'standard',
  infill:   20,
  color:    'black',
  qty:      1,
};

// ===== Tabele wartości =====
const PRICES  = { PLA: 0.028, PETG: 0.038 };
const Q_MUL   = { draft: 0.8,  standard: 1.0,   fine: 1.5 };
const Q_TIME  = { draft: '2–3 dni', standard: '3–5 dni', fine: '5–7 dni' };
const Q_LABEL = { draft: 'Draft · 0.3mm', standard: 'Standard · 0.2mm', fine: 'Fine · 0.1mm' };

// ===== Obliczanie ceny =====
function estimateVolume(bytes) {
  return Math.max(8, Math.min(800, bytes / 1200));
}

function calcPrice() {
  if (!state.file) return null;
  const vol   = estimateVolume(state.file.size);
  const base  = vol * (state.infill / 100) * PRICES[state.material];
  const timeC = vol * 0.012;
  const raw   = (base + timeC) * Q_MUL[state.quality] * 1.23 * state.qty;
  return Math.max(15 * state.qty, Math.round(raw * 100) / 100);
}

// ===== Aktualizacja wyceny w UI =====
function updatePrice() {
  const p = calcPrice();
  if (p === null) return;

  document.getElementById('priceVal').textContent   = p.toFixed(2);
  document.getElementById('bdMaterial').textContent = state.material;
  document.getElementById('bdQuality').textContent  = Q_LABEL[state.quality];
  document.getElementById('bdInfill').textContent   = state.infill + '%';
  document.getElementById('bdQty').textContent      = state.qty + ' szt.';
  document.getElementById('bdTime').textContent     = Q_TIME[state.quality];

  const btn = document.getElementById('orderBtn');
  btn.disabled    = false;
  btn.textContent = 'Złóż zamówienie · ' + p.toFixed(2) + ' zł';
}

function showPricePanel() {
  document.getElementById('pricePlaceholder').classList.add('hidden');
  document.getElementById('priceContent').classList.add('visible');
}

// ===== Obsługa uploadu pliku =====
const uploadZone = document.getElementById('uploadZone');
const fileInput  = document.getElementById('fileInput');

uploadZone.addEventListener('click',     () => fileInput.click());
uploadZone.addEventListener('dragover',  e  => { e.preventDefault(); uploadZone.classList.add('drag-over'); });
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag-over'));
uploadZone.addEventListener('drop', e => {
  e.preventDefault();
  uploadZone.classList.remove('drag-over');
  if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', e => {
  if (e.target.files[0]) handleFile(e.target.files[0]);
});

function handleFile(f) {
  const ext = '.' + f.name.split('.').pop().toLowerCase();
  if (!['.stl', '.obj', '.3mf'].includes(ext)) {
    alert('Nieobsługiwany format. Użyj .STL, .OBJ lub .3MF');
    return;
  }
  state.file = f;
  document.getElementById('fileName').textContent = f.name;
  document.getElementById('fileSize').textContent = formatBytes(f.size);
  uploadZone.style.display = 'none';
  document.getElementById('fileInfo').classList.add('visible');
  showPricePanel();
  updatePrice();
}

function removeFile() {
  state.file      = null;
  fileInput.value = '';
  uploadZone.style.display = 'flex';
  document.getElementById('fileInfo').classList.remove('visible');
  document.getElementById('pricePlaceholder').classList.remove('hidden');
  document.getElementById('priceContent').classList.remove('visible');
}

function formatBytes(b) {
  if (b < 1024)    return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(1) + ' MB';
}

// ===== Przyciski opcji (materiał, jakość, kolor, ilość) =====
function selectOption(btn, type) {
  btn.parentElement.querySelectorAll('.option-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  const v = btn.dataset.val;
  if      (type === 'material') state.material = v;
  else if (type === 'quality')  state.quality  = v;
  else if (type === 'color')    state.color    = v;
  else if (type === 'qty')      state.qty      = parseInt(v);
  updatePrice();
}

function updateInfill(v) {
  state.infill = parseInt(v);
  document.getElementById('infillVal').textContent = v + '%';
  updatePrice();
}

// ===== Składanie zamówienia =====
async function submitOrder() {
  const name  = document.getElementById('orderName').value.trim();
  const email = document.getElementById('orderEmail').value.trim();
  if (!name)                          { document.getElementById('orderName').focus();  return; }
  if (!email || !email.includes('@')) { document.getElementById('orderEmail').focus(); return; }
  if (!state.file) return;

  const btn   = document.getElementById('orderBtn');
  const price = calcPrice();
  btn.disabled  = true;
  btn.innerHTML = '<div class="spinner"></div>';

  const formData = new FormData();
  formData.append('file',     state.file);
  formData.append('name',     name);
  formData.append('email',    email);
  formData.append('phone',    document.getElementById('orderPhone').value.trim());
  formData.append('notes',    document.getElementById('orderNotes').value.trim());
  formData.append('material', state.material);
  formData.append('quality',  state.quality);
  formData.append('infill',   state.infill);
  formData.append('color',    state.color);
  formData.append('qty',      state.qty);
  formData.append('price',    price);

  try {
    const res  = await fetch('/api/orders', { method: 'POST', body: formData });
    const data = await res.json();

    if (!res.ok) throw new Error(data.error || 'Błąd serwera');

    // Przekieruj do Stripe Checkout
    window.location.href = data.checkoutUrl;
  } catch (err) {
    alert('Nie udało się złożyć zamówienia:\n' + err.message);
    btn.disabled    = false;
    btn.textContent = 'Złóż zamówienie · ' + price.toFixed(2) + ' zł';
  }
}

function closeSuccess() {
  document.getElementById('successOverlay').classList.remove('visible');
  removeFile();
  ['orderName', 'orderEmail', 'orderPhone', 'orderNotes'].forEach(id => {
    document.getElementById(id).value = '';
  });
  const btn = document.getElementById('orderBtn');
  btn.disabled    = true;
  btn.textContent = 'Wgraj plik, aby zamówić';
}
