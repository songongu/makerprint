require('dotenv').config();

const express = require('express');
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');
const Stripe  = require('stripe');

// ===== Konfiguracja =====
const PORT             = process.env.PORT             || 3000;
const BASE_URL         = process.env.BASE_URL         || `http://localhost:${PORT}`;
const STRIPE_SECRET    = process.env.STRIPE_SECRET_KEY;
const WEBHOOK_SECRET   = process.env.STRIPE_WEBHOOK_SECRET;

if (!STRIPE_SECRET) {
  console.error('BŁĄD: Brak STRIPE_SECRET_KEY w pliku .env');
  console.error('Skopiuj server/.env.example jako server/.env i uzupełnij klucze.');
  process.exit(1);
}

const stripe = Stripe(STRIPE_SECRET);
const app    = express();

// ===== Ścieżki =====
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const ORDERS_FILE = path.join(__dirname, 'orders.json');

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
if (!fs.existsSync(ORDERS_FILE)) fs.writeFileSync(ORDERS_FILE, '[]', 'utf8');

// ===== Multer =====
const storage = multer.diskStorage({
  destination: UPLOADS_DIR,
  filename: (_req, file, cb) => {
    const ext    = path.extname(file.originalname).toLowerCase();
    const unique = Date.now() + '-' + crypto.randomBytes(4).toString('hex');
    cb(null, unique + ext);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['.stl', '.obj', '.3mf'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) return cb(null, true);
    cb(new Error('Nieobsługiwany format pliku. Użyj .STL, .OBJ lub .3MF'));
  },
});

// ===== Helpers =====
function readOrders()         { return JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf8')); }
function writeOrders(orders)  { fs.writeFileSync(ORDERS_FILE, JSON.stringify(orders, null, 2), 'utf8'); }
function updateOrderStatus(orderId, status, extra = {}) {
  const orders = readOrders();
  const idx    = orders.findIndex(o => o.id === orderId);
  if (idx === -1) return false;
  orders[idx] = { ...orders[idx], status, ...extra };
  writeOrders(orders);
  return true;
}

// ===== WEBHOOK (musi być PRZED express.json — Stripe wymaga raw body) =====
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  if (!WEBHOOK_SECRET) {
    console.warn('Brak STRIPE_WEBHOOK_SECRET — webhook pominięty');
    return res.json({ received: true });
  }

  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook: nieprawidłowy podpis —', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const orderId = session.metadata?.orderId;

    if (orderId) {
      const ok = updateOrderStatus(orderId, 'opłacone', {
        stripeSessionId:       session.id,
        stripePaymentIntentId: session.payment_intent,
        paidAt:                new Date().toISOString(),
      });
      const ts = new Date().toLocaleString('pl-PL');
      console.log(`[${ts}] ${ok ? '✓ Płatność potwierdzona' : '⚠ Zamówienie nie znalezione'}: ${orderId}`);
    }
  }

  if (event.type === 'checkout.session.expired') {
    const orderId = event.data.object.metadata?.orderId;
    if (orderId) updateOrderStatus(orderId, 'wygasłe');
  }

  res.json({ received: true });
});

// ===== Middleware (po webhook) =====
app.use(express.json());
app.use(express.static(path.join(__dirname, '..')));

// ===== POST /api/orders =====
app.post('/api/orders', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Brak pliku modelu 3D' });
    }

    const { name, email, phone, notes, material, quality, infill, color, qty, price } = req.body;

    if (!name || !name.trim())        return res.status(400).json({ error: 'Imię i nazwisko są wymagane' });
    if (!email || !email.includes('@')) return res.status(400).json({ error: 'Podaj poprawny adres email' });

    const parsedPrice  = parseFloat(price);
    const parsedInfill = parseInt(infill, 10);
    const parsedQty    = parseInt(qty, 10);

    if (isNaN(parsedPrice) || parsedPrice <= 0) {
      return res.status(400).json({ error: 'Nieprawidłowa cena' });
    }

    const orderId = 'MP-' + Math.floor(100000 + Math.random() * 900000);

    const qualityLabels = { draft: 'Draft 0.3mm', standard: 'Standard 0.2mm', fine: 'Fine 0.1mm' };

    // Utwórz sesję Stripe Checkout
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency: 'pln',
          product_data: {
            name:        `Druk 3D MakerPrint — ${material} ${qualityLabels[quality] || quality}`,
            description: `Plik: ${req.file.originalname} · Ilość: ${parsedQty} szt. · Wypełnienie: ${parsedInfill}% · Kolor: ${color}`,
          },
          unit_amount: Math.round(parsedPrice * 100), // grosze
        },
        quantity: 1,
      }],
      mode:           'payment',
      customer_email: email.trim().toLowerCase(),
      metadata:       { orderId },
      success_url:    `${BASE_URL}/success.html?order_id=${orderId}`,
      cancel_url:     `${BASE_URL}/cancel.html?order_id=${orderId}`,
      expires_at:     Math.floor(Date.now() / 1000) + 30 * 60, // 30 minut
    });

    // Zapisz zamówienie ze statusem oczekuje_na_platnosc
    const order = {
      id:        orderId,
      createdAt: new Date().toISOString(),
      status:    'oczekuje_na_platnosc',
      stripeSessionId: session.id,
      customer: {
        name:  name.trim(),
        email: email.trim().toLowerCase(),
        phone: phone ? phone.trim() : null,
        notes: notes ? notes.trim() : null,
      },
      print: { material, quality, infill: parsedInfill, color, qty: parsedQty, price: parsedPrice },
      file:  { originalName: req.file.originalname, savedAs: req.file.filename, sizeBytes: req.file.size },
    };

    const orders = readOrders();
    orders.push(order);
    writeOrders(orders);

    const ts = new Date().toLocaleString('pl-PL');
    console.log(`[${ts}] Nowe zamówienie: ${orderId} — ${order.customer.name} <${order.customer.email}> — ${parsedPrice.toFixed(2)} zł`);

    return res.json({ success: true, orderId, checkoutUrl: session.url });

  } catch (err) {
    console.error('Błąd /api/orders:', err.message);
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Plik jest za duży. Maksymalny rozmiar to 100 MB' });
    }
    return res.status(500).json({ error: err.message || 'Wewnętrzny błąd serwera' });
  }
});

// ===== GET /api/orders/:id =====
app.get('/api/orders/:id', (req, res) => {
  try {
    const orders = readOrders();
    const order  = orders.find(o => o.id === req.params.id);
    if (!order) return res.status(404).json({ error: 'Zamówienie nie istnieje' });

    return res.json({
      id:        order.id,
      status:    order.status,
      createdAt: order.createdAt,
      material:  order.print.material,
      quality:   order.print.quality,
      qty:       order.print.qty,
      price:     order.print.price,
    });
  } catch (err) {
    console.error('Błąd /api/orders/:id:', err.message);
    return res.status(500).json({ error: 'Wewnętrzny błąd serwera' });
  }
});

// ===== Start =====
app.listen(PORT, () => {
  console.log(`MakerPrint server działa na ${BASE_URL}`);
  console.log(`Zamówienia: ${ORDERS_FILE}`);
  console.log(`Pliki:      ${UPLOADS_DIR}`);
});
