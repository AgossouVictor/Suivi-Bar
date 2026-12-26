const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { generateWorkbookBuffer } = require('./xlsx_exporter');

const PORT = Number(process.env.PORT || 3847);
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = process.env.VERCEL ? '/tmp/bar-data' : path.join(ROOT_DIR, 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const DB_PATH = path.join(DATA_DIR, 'bar_database.json');
const BRIDGE_SCRIPT = path.join(ROOT_DIR, 'excel_bridge.ps1');
const DEFAULT_XLSM = path.resolve(ROOT_DIR, '..', 'Gestion_Suivi_Bar_Automatise.xlsm');
const DEFAULT_XLSX = path.resolve(ROOT_DIR, '..', 'Gestion_Suivi_Bar_Automatise.xlsx');

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function defaultDatabase() {
  return {
    settings: { currency: 'FCFA', priceAlertThreshold: 0.2, barName: 'Gestion & Suivi Bar Pro' },
    products: [],
    waitresses: [],
    categories: [
      { name: 'Ã‰lectricitÃ©', status: 'Actif' },
      { name: 'Eau', status: 'Actif' },
      { name: 'Transport', status: 'Actif' },
      { name: 'Entretien', status: 'Actif' },
      { name: 'Personnel', status: 'Actif' },
      { name: 'Approvisionnement divers', status: 'Actif' },
      { name: 'Autres charges', status: 'Actif' }
    ],
    paymentModes: [
      { name: 'EspÃ¨ces', status: 'Actif' },
      { name: 'MoMo', status: 'Actif' },
      { name: 'Banque', status: 'Actif' }
    ],
    purchases: [],
    inventories: [],
    salesPeriods: [],
    pendingInventoryPeriod: null,
    waitressSales: [],
    expenses: []
  };
}

function normalizeDb(raw) {
  const base = defaultDatabase();
  const db = Object.assign({}, base, raw || {});
  db.settings = Object.assign({}, base.settings, db.settings || {});
  db.products = Array.isArray(db.products) ? db.products : [];
  db.waitresses = Array.isArray(db.waitresses) ? db.waitresses : [];
  db.categories = Array.isArray(db.categories) && db.categories.length ? db.categories : base.categories;
  db.paymentModes = Array.isArray(db.paymentModes) && db.paymentModes.length ? db.paymentModes : base.paymentModes;
  db.purchases = Array.isArray(db.purchases) ? db.purchases : [];
  db.inventories = Array.isArray(db.inventories) ? db.inventories : [];
  db.salesPeriods = Array.isArray(db.salesPeriods) ? db.salesPeriods : [];
  db.waitressSales = Array.isArray(db.waitressSales) ? db.waitressSales : [];
  db.expenses = Array.isArray(db.expenses) ? db.expenses : [];
  return db;
}

function readDb() {
  ensureDirs();
  if (!fs.existsSync(DB_PATH)) {
    const db = defaultDatabase();
    writeDb(db, false);
    return db;
  }
  const content = fs.readFileSync(DB_PATH, 'utf8');
  return normalizeDb(JSON.parse(content));
}

function writeDb(db, withBackup = true) {
  ensureDirs();
  if (withBackup && fs.existsSync(DB_PATH)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const bkpFiles = fs.readdirSync(BACKUP_DIR).sort();
    if (bkpFiles.length > 25) {
      for (let i = 0; i < bkpFiles.length - 25; i++) {
        try { fs.unlinkSync(path.join(BACKUP_DIR, bkpFiles[i])); } catch {}
      }
    }
    fs.copyFileSync(DB_PATH, path.join(BACKUP_DIR, `backup_${stamp}.json`));
  }
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_PATH);
}

function runExcelBridge(mode, excelPath, jsonPath) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', BRIDGE_SCRIPT, '-Mode', mode, '-ExcelPath', excelPath, '-JsonPath', jsonPath],
      { timeout: 60000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          return reject(new Error(stderr || stdout || err.message));
        }
        resolve(stdout.trim());
      }
    );
  });
}

async function seedFromExcelIfNeeded() {
  ensureDirs();
  if (fs.existsSync(DB_PATH)) return;
  const src = fs.existsSync(DEFAULT_XLSM) ? DEFAULT_XLSM : (fs.existsSync(DEFAULT_XLSX) ? DEFAULT_XLSX : null);
  if (src) {
    try {
      const tmpJson = path.join(DATA_DIR, 'seed_import.json');
      await runExcelBridge('import', src, tmpJson);
      const imported = normalizeDb(JSON.parse(fs.readFileSync(tmpJson, 'utf8')));
      fs.unlinkSync(tmpJson);
      writeDb(imported, false);
      console.log(`Base initialisÃ©e depuis ${path.basename(src)} (${imported.products.length} produits, ${imported.purchases.length} achats).`);
      return;
    } catch (e) {
      console.warn('Import initial Excel ignorÃ© :', e.message);
    }
  }
  writeDb(defaultDatabase(), false);
}

function computeProductStats(db) {
  const soldByProduct = new Map();
  for (const sp of db.salesPeriods) {
    for (const it of (sp.items || [])) {
      soldByProduct.set(it.product, (soldByProduct.get(it.product) || 0) + Number(it.soldQty || 0));
    }
  }
  const purQtyByProduct = new Map();
  const purAmtByProduct = new Map();
  for (const p of db.purchases) {
    purQtyByProduct.set(p.product, (purQtyByProduct.get(p.product) || 0) + Number(p.bottles || 0));
    purAmtByProduct.set(p.product, (purAmtByProduct.get(p.product) || 0) + Number(p.totalAmount || 0));
  }

  return db.products.map((prod) => {
    const refUnitCost = prod.bottlesPerCrate > 0 ? prod.refCratePrice / prod.bottlesPerCrate : 0;
    const boughtQty = purQtyByProduct.get(prod.name) || 0;
    const boughtAmt = purAmtByProduct.get(prod.name) || 0;
    const soldQty = soldByProduct.get(prod.name) || 0;
    const currentStock = Number(prod.initialStock || 0) + boughtQty - soldQty;
    const totalPoolQty = Number(prod.initialStock || 0) + boughtQty;
    const totalPoolVal = Number(prod.initialStock || 0) * refUnitCost + boughtAmt;
    const currentCmp = totalPoolQty > 0 ? totalPoolVal / totalPoolQty : refUnitCost;
    const stockValue = Math.max(0, currentStock) * currentCmp;
    let stockStatus = 'OK';
    if (currentStock <= 0) stockStatus = 'RUPTURE';
    else if (currentStock <= Number(prod.alertThreshold || 0)) stockStatus = 'STOCK FAIBLE';
    return {
      ...prod,
      refUnitCost,
      refUnitMargin: Number(prod.salePrice || 0) - refUnitCost,
      boughtQty,
      boughtAmt,
      soldQty,
      currentStock,
      currentCmp,
      stockValue,
      stockStatus
    };
  });
}

function computeInventoryPreview(db, dateDebut, dateFin, physicalMap = {}) {
  if (!dateDebut || !dateFin) {
    throw new Error('Veuillez renseigner la date du dernier inventaire et la date du nouvel inventaire.');
  }
  if (dateFin < dateDebut) {
    throw new Error('La date du nouvel inventaire doit Ãªtre supÃ©rieure ou Ã©gale Ã  la date de dÃ©but.');
  }

  const priorInv = db.inventories.find((inv) => inv.dateFin === dateDebut) || null;
  const priorByProd = new Map();
  if (priorInv) {
    for (const it of (priorInv.items || [])) {
      priorByProd.set(it.product, it);
    }
  }

  const items = db.products.map((prod) => {
    const refUnitCost = prod.bottlesPerCrate > 0 ? prod.refCratePrice / prod.bottlesPerCrate : 0;
    const prior = priorByProd.get(prod.name);
    const openingStock = prior ? Number(prior.physicalStock || 0) : Number(prod.initialStock || 0);
    const openingCmp = prior ? Number(prior.cmp || refUnitCost) : refUnitCost;

    let purchasesQty = 0;
    let purchasesAmount = 0;
    for (const a of db.purchases) {
      if (a.product !== prod.name) continue;
      const inRange = prior
        ? (a.date > dateDebut && a.date <= dateFin)
        : (a.date <= dateFin);
      if (inRange) {
        purchasesQty += Number(a.bottles || 0);
        purchasesAmount += Number(a.totalAmount || 0);
      }
    }

    const availableStock = openingStock + purchasesQty;
    const denom = Math.max(0, openingStock) + purchasesQty;
    const cmp = denom > 0 ? ((Math.max(0, openingStock) * openingCmp) + purchasesAmount) / denom : openingCmp;

    const rawPhys = physicalMap[prod.name];
    const hasPhysical = rawPhys !== undefined && rawPhys !== null && String(rawPhys).trim() !== '';
    const physicalStock = hasPhysical ? Number(rawPhys) : null;
    const soldQty = hasPhysical ? (availableStock - physicalStock) : null;
    const salePrice = Number(prod.salePrice || 0);
    const revenue = soldQty !== null ? soldQty * salePrice : null;
    const cogs = soldQty !== null ? soldQty * cmp : null;
    const margin = revenue !== null ? revenue - cogs : null;

    let controlStatus = 'Ã€ COMPTER';
    if (hasPhysical) {
      controlStatus = soldQty < 0 ? 'VENTE NÃ‰G.' : 'OK';
    }

    return {
      code: prod.code,
      product: prod.name,
      format: prod.format,
      status: prod.status,
      openingStock,
      openingCmp,
      purchasesQty,
      purchasesAmount,
      availableStock,
      physicalStock,
      soldQty,
      salePrice,
      revenue,
      cmp,
      cogs,
      margin,
      controlStatus
    };
  });

  const countedItems = items.filter((it) => it.physicalStock !== null);
  const totals = {
    countedProducts: countedItems.length,
    openingStock: items.reduce((s, x) => s + x.openingStock, 0),
    purchasesQty: items.reduce((s, x) => s + x.purchasesQty, 0),
    availableStock: items.reduce((s, x) => s + x.availableStock, 0),
    physicalStock: countedItems.reduce((s, x) => s + x.physicalStock, 0),
    soldQty: countedItems.reduce((s, x) => s + x.soldQty, 0),
    revenue: countedItems.reduce((s, x) => s + x.revenue, 0),
    cogs: countedItems.reduce((s, x) => s + x.cogs, 0),
    margin: countedItems.reduce((s, x) => s + x.margin, 0)
  };

  return { dateDebut, dateFin, linkedPriorInventory: Boolean(priorInv), items, totals };
}

function getLastInventoryDate(db) {
  if (!db.inventories.length) return '';
  return db.inventories.map((i) => i.dateFin).sort().slice(-1)[0];
}

function buildStatePayload(db) {
  const productStats = computeProductStats(db);
  const lastInventoryDate = getLastInventoryDate(db);
  return {
    ...db,
    productStats,
    lastInventoryDate
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 15 * 1024 * 1024) reject(new Error('RequÃªte trop volumineuse'));
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('JSON invalide'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serveStatic(req, res, urlPath) {
  const cleanPath = decodeURIComponent(urlPath.split('?')[0]);
  const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, rel);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(fullPath).pipe(res);
}

async function handleApi(req, res, pathname) {
  const method = req.method;

  if (method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, buildStatePayload(readDb()));
  }

  if (method === 'PUT' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    const db = readDb();
    db.settings = {
      currency: String(body.currency || db.settings.currency || 'FCFA').trim(),
      priceAlertThreshold: Math.max(0, Number(body.priceAlertThreshold ?? db.settings.priceAlertThreshold ?? 0.2)),
      barName: String(body.barName || db.settings.barName || 'Gestion & Suivi Bar Pro').trim()
    };
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  // PRODUCTS CRUD
  if (method === 'POST' && pathname === '/api/products') {
    const b = await readJsonBody(req);
    const name = String(b.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'La dÃ©signation du produit est obligatoire.' });
    const db = readDb();
    if (db.products.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      return sendJson(res, 400, { error: 'Un produit avec ce nom existe dÃ©jÃ .' });
    }
    const maxNum = db.products.reduce((m, p) => Math.max(m, parseInt(String(p.code || '').replace(/\D/g, ''), 10) || 0), 0);
    const code = `PRD-${String(maxNum + 1).padStart(3, '0')}`;
    const prod = {
      id: code,
      code,
      name,
      format: String(b.format || '').trim(),
      bottlesPerCrate: Math.max(1, parseInt(b.bottlesPerCrate, 10) || 12),
      refCratePrice: Math.max(0, Number(b.refCratePrice) || 0),
      salePrice: Math.max(0, Number(b.salePrice) || 0),
      initialStock: Math.max(0, parseInt(b.initialStock, 10) || 0),
      alertThreshold: Math.max(0, parseInt(b.alertThreshold, 10) || 0),
      status: b.status === 'Inactif' ? 'Inactif' : 'Actif'
    };
    db.products.push(prod);
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  if (method === 'PUT' && pathname.startsWith('/api/products/')) {
    const id = decodeURIComponent(pathname.slice('/api/products/'.length));
    const b = await readJsonBody(req);
    const db = readDb();
    const idx = db.products.findIndex((p) => p.id === id || p.code === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Produit introuvable.' });
    const oldName = db.products[idx].name;
    const newName = String(b.name || oldName).trim();
    if (!newName) return sendJson(res, 400, { error: 'DÃ©signation invalide.' });
    if (db.products.some((p, i) => i !== idx && p.name.toLowerCase() === newName.toLowerCase())) {
      return sendJson(res, 400, { error: 'Un autre produit porte dÃ©jÃ  ce nom.' });
    }
    db.products[idx] = {
      ...db.products[idx],
      name: newName,
      format: String(b.format ?? db.products[idx].format).trim(),
      bottlesPerCrate: Math.max(1, parseInt(b.bottlesPerCrate ?? db.products[idx].bottlesPerCrate, 10) || 1),
      refCratePrice: Math.max(0, Number(b.refCratePrice ?? db.products[idx].refCratePrice) || 0),
      salePrice: Math.max(0, Number(b.salePrice ?? db.products[idx].salePrice) || 0),
      initialStock: Math.max(0, parseInt(b.initialStock ?? db.products[idx].initialStock, 10) || 0),
      alertThreshold: Math.max(0, parseInt(b.alertThreshold ?? db.products[idx].alertThreshold, 10) || 0),
      status: b.status === 'Inactif' ? 'Inactif' : 'Actif'
    };
    if (oldName !== newName) {
      db.purchases.forEach((p) => { if (p.product === oldName) p.product = newName; });
      db.inventories.forEach((inv) => (inv.items || []).forEach((it) => { if (it.product === oldName) it.product = newName; }));
      db.salesPeriods.forEach((sp) => (sp.items || []).forEach((it) => { if (it.product === oldName) it.product = newName; }));
      if (db.pendingInventoryPeriod) {
        (db.pendingInventoryPeriod.items || []).forEach((it) => { if (it.product === oldName) it.product = newName; });
      }
    }
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  // WAITRESSES CRUD
  if (method === 'POST' && pathname === '/api/waitresses') {
    const b = await readJsonBody(req);
    const name = String(b.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Le nom de la serveuse est requis.' });
    const db = readDb();
    if (db.waitresses.some((w) => w.name.toLowerCase() === name.toLowerCase())) {
      return sendJson(res, 400, { error: 'Cette serveuse existe dÃ©jÃ .' });
    }
    const id = `SRV-${String(db.waitresses.length + 1).padStart(3, '0')}`;
    db.waitresses.push({ id, name, status: b.status === 'Inactif' ? 'Inactif' : 'Actif' });
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  if (method === 'PUT' && pathname.startsWith('/api/waitresses/')) {
    const id = decodeURIComponent(pathname.slice('/api/waitresses/'.length));
    const b = await readJsonBody(req);
    const db = readDb();
    const idx = db.waitresses.findIndex((w) => w.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Serveuse introuvable.' });
    const oldName = db.waitresses[idx].name;
    const newName = String(b.name || oldName).trim();
    db.waitresses[idx] = { ...db.waitresses[idx], name: newName, status: b.status === 'Inactif' ? 'Inactif' : 'Actif' };
    if (oldName !== newName) {
      db.waitressSales.forEach((ws) => { if (ws.waitress === oldName) ws.waitress = newName; });
    }
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  // CATEGORIES & PAYMENT MODES
  if (method === 'POST' && pathname === '/api/categories') {
    const b = await readJsonBody(req);
    const name = String(b.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Nom de catÃ©gorie requis.' });
    const db = readDb();
    if (db.categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      return sendJson(res, 400, { error: 'CatÃ©gorie dÃ©jÃ  existante.' });
    }
    db.categories.push({ name, status: 'Actif' });
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  if (method === 'PUT' && pathname.startsWith('/api/categories/')) {
    const name = decodeURIComponent(pathname.slice('/api/categories/'.length));
    const b = await readJsonBody(req);
    const db = readDb();
    const c = db.categories.find((x) => x.name === name);
    if (!c) return sendJson(res, 404, { error: 'CatÃ©gorie introuvable.' });
    c.status = b.status === 'Inactif' ? 'Inactif' : 'Actif';
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  // PURCHASES
  if (method === 'POST' && pathname === '/api/purchases/batch') {
    const b = await readJsonBody(req);
    const date = String(b.date || '').trim();
    const defaultSupplier = String(b.supplier || '').trim();
    const lines = Array.isArray(b.lines) ? b.lines : [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return sendJson(res, 400, { error: 'Veuillez sÃ©lectionner une date d\'achat valide.' });
    }
    const db = readDb();
    const validLines = lines.filter((l) => l && String(l.product || '').trim() !== '');
    if (!validLines.length) {
      return sendJson(res, 400, { error: 'Ajoutez au moins un produit au bordereau.' });
    }

    for (const line of validLines) {
      const prod = db.products.find((p) => p.name === line.product);
      if (!prod) return sendJson(res, 400, { error: `Produit inconnu : ${line.product}` });
      const crates = Number(line.crates);
      if (!Number.isFinite(crates) || crates <= 0) {
        return sendJson(res, 400, { error: `QuantitÃ© de casiers invalide pour ${prod.name}.` });
      }
      const cratePrice = (line.cratePrice !== undefined && line.cratePrice !== null && String(line.cratePrice).trim() !== '')
        ? Number(line.cratePrice)
        : Number(prod.refCratePrice);
      if (!Number.isFinite(cratePrice) || cratePrice < 0) {
        return sendJson(res, 400, { error: `Prix casier invalide pour ${prod.name}.` });
      }
      const bottles = crates * Number(prod.bottlesPerCrate);
      const totalAmount = crates * cratePrice;
      const id = `ACH-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      db.purchases.push({
        id,
        date,
        product: prod.name,
        crates,
        bottles,
        cratePrice,
        totalAmount,
        supplier: String(line.supplier || defaultSupplier || '').trim()
      });
    }
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  if (method === 'DELETE' && pathname.startsWith('/api/purchases/')) {
    const id = decodeURIComponent(pathname.slice('/api/purchases/'.length));
    const db = readDb();
    db.purchases = db.purchases.filter((p) => p.id !== id);
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  // INVENTORIES (PREVIEW & VALIDATE -> LINKED TO VENTES)
  if (method === 'POST' && pathname === '/api/inventories/preview') {
    const b = await readJsonBody(req);
    const db = readDb();
    const preview = computeInventoryPreview(db, String(b.dateDebut || ''), String(b.dateFin || ''), b.physicalCounts || {});
    return sendJson(res, 200, preview);
  }

  if (method === 'POST' && pathname === '/api/inventories/validate') {
    const b = await readJsonBody(req);
    const db = readDb();
    const preview = computeInventoryPreview(db, String(b.dateDebut || ''), String(b.dateFin || ''), b.physicalCounts || {});
    const countedItems = preview.items.filter((it) => it.physicalStock !== null);
    if (!countedItems.length) {
      return sendJson(res, 400, { error: 'Veuillez renseigner le stock physique d\'au moins un produit avant de valider.' });
    }
    for (const it of countedItems) {
      if (it.physicalStock < 0) {
        return sendJson(res, 400, { error: `Stock physique nÃ©gatif interdit pour ${it.product}.` });
      }
    }

    const existingIdx = db.inventories.findIndex((i) => i.dateDebut === preview.dateDebut && i.dateFin === preview.dateFin);
    const invId = existingIdx >= 0
      ? db.inventories[existingIdx].id
      : `INV-${String(db.inventories.length + 1).padStart(3, '0')}`;

    const invRecord = {
      id: invId,
      dateDebut: preview.dateDebut,
      dateFin: preview.dateFin,
      validatedAt: new Date().toISOString().slice(0, 10),
      items: countedItems
    };

    if (existingIdx >= 0) db.inventories[existingIdx] = invRecord;
    else db.inventories.push(invRecord);

    // Link directly to Ventes sheet (ready to verify and click ENREGISTRER)
    db.pendingInventoryPeriod = {
      inventoryId: invId,
      dateDebut: preview.dateDebut,
      dateFin: preview.dateFin,
      validatedAt: invRecord.validatedAt,
      items: countedItems,
      totals: preview.totals
    };

    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  // VENTES (SAVE VALIDATED INVENTORY PERIOD)
  if (method === 'POST' && pathname === '/api/sales-periods/save') {
    const db = readDb();
    const pending = db.pendingInventoryPeriod;
    if (!pending || !pending.items || !pending.items.length) {
      return sendJson(res, 400, { error: 'Aucun inventaire validÃ© en attente. Validez d\'abord un inventaire.' });
    }

    const existingIdx = db.salesPeriods.findIndex(
      (sp) => sp.dateDebut === pending.dateDebut && sp.dateFin === pending.dateFin
    );

    const maxNum = db.salesPeriods.reduce((m, sp) => Math.max(m, parseInt(String(sp.id || '').replace(/\D/g, ''), 10) || 0), 0);
    const perId = existingIdx >= 0 ? db.salesPeriods[existingIdx].id : `PER-${String(maxNum + 1).padStart(3, '0')}`;

    const items = pending.items.map((it) => ({
      product: it.product,
      format: it.format,
      openingStock: it.openingStock,
      purchasesQty: it.purchasesQty,
      physicalStock: it.physicalStock,
      soldQty: it.soldQty,
      salePrice: it.salePrice,
      revenue: it.revenue,
      cmp: it.cmp,
      cogs: it.cogs,
      margin: it.margin
    }));

    const totalQty = items.reduce((s, x) => s + Number(x.soldQty || 0), 0);
    const totalRevenue = items.reduce((s, x) => s + Number(x.revenue || 0), 0);
    const totalCogs = items.reduce((s, x) => s + Number(x.cogs || 0), 0);
    const totalMargin = totalRevenue - totalCogs;

    const spRecord = {
      id: perId,
      dateDebut: pending.dateDebut,
      dateFin: pending.dateFin,
      savedAt: new Date().toISOString().slice(0, 10),
      totalQty,
      totalRevenue,
      totalCogs,
      totalMargin,
      items
    };

    if (existingIdx >= 0) db.salesPeriods[existingIdx] = spRecord;
    else db.salesPeriods.push(spRecord);

    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  if (method === 'DELETE' && pathname.startsWith('/api/sales-periods/')) {
    const id = decodeURIComponent(pathname.slice('/api/sales-periods/'.length));
    const db = readDb();
    db.salesPeriods = db.salesPeriods.filter((sp) => sp.id !== id);
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  // WAITRESS SALES (INDEPENDENT TRACKING)
  if (method === 'POST' && pathname === '/api/waitress-sales/batch') {
    const b = await readJsonBody(req);
    const date = String(b.date || '').trim();
    const lines = Array.isArray(b.lines) ? b.lines : [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return sendJson(res, 400, { error: 'Veuillez sÃ©lectionner une date valide.' });
    }
    const valid = lines.filter((l) => l && String(l.waitress || '').trim() !== '');
    if (!valid.length) {
      return sendJson(res, 400, { error: 'Ajoutez au moins une serveuse avec son chiffre d\'affaires.' });
    }
    const db = readDb();
    for (const l of valid) {
      const amt = Number(l.amount);
      if (!Number.isFinite(amt) || amt < 0) {
        return sendJson(res, 400, { error: `Montant invalide pour ${l.waitress}.` });
      }
      db.waitressSales.push({
        id: `SRV-V-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        date,
        waitress: String(l.waitress).trim(),
        amount: amt,
        note: String(l.note || '').trim()
      });
    }
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  if (method === 'DELETE' && pathname.startsWith('/api/waitress-sales/')) {
    const id = decodeURIComponent(pathname.slice('/api/waitress-sales/'.length));
    const db = readDb();
    db.waitressSales = db.waitressSales.filter((ws) => ws.id !== id);
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  // EXPENSES
  if (method === 'POST' && pathname === '/api/expenses') {
    const b = await readJsonBody(req);
    const date = String(b.date || '').trim();
    const label = String(b.label || '').trim();
    const category = String(b.category || '').trim();
    const paymentMode = String(b.paymentMode || '').trim();
    const amount = Number(b.amount);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !label || !category || !paymentMode || !Number.isFinite(amount) || amount <= 0) {
      return sendJson(res, 400, { error: 'Tous les champs obligatoires (Date, DÃ©signation, CatÃ©gorie, Montant > 0, Mode) doivent Ãªtre remplis.' });
    }
    const db = readDb();
    db.expenses.push({
      id: `DEP-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      date,
      label,
      category,
      amount,
      paymentMode,
      note: String(b.note || '').trim()
    });
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  if (method === 'DELETE' && pathname.startsWith('/api/expenses/')) {
    const id = decodeURIComponent(pathname.slice('/api/expenses/'.length));
    const db = readDb();
    db.expenses = db.expenses.filter((e) => e.id !== id);
    writeDb(db);
    return sendJson(res, 200, buildStatePayload(db));
  }

  // EXCEL IMPORT & EXPORT
  if (method === 'POST' && pathname === '/api/excel/import') {
    const b = await readJsonBody(req);
    let targetPath = fs.existsSync(DEFAULT_XLSM) ? DEFAULT_XLSM : DEFAULT_XLSX;
    let tempUpload = null;
    if (b.fileBase64 && b.fileName) {
      const ext = path.extname(String(b.fileName)).toLowerCase() === '.xlsm' ? '.xlsm' : '.xlsx';
      tempUpload = path.join(DATA_DIR, `upload_${Date.now()}${ext}`);
      fs.writeFileSync(tempUpload, Buffer.from(String(b.fileBase64), 'base64'));
      targetPath = tempUpload;
    } else if (!fs.existsSync(targetPath)) {
      return sendJson(res, 404, { error: 'Aucun fichier Excel source trouvÃ© dans le dossier parent.' });
    }
    const tmpJson = path.join(DATA_DIR, `import_${Date.now()}.json`);
    try {
      await runExcelBridge('import', targetPath, tmpJson);
      const imported = normalizeDb(JSON.parse(fs.readFileSync(tmpJson, 'utf8')));
      writeDb(imported, true);
      return sendJson(res, 200, buildStatePayload(imported));
    } finally {
      try { if (fs.existsSync(tmpJson)) fs.unlinkSync(tmpJson); } catch {}
      try { if (tempUpload && fs.existsSync(tempUpload)) fs.unlinkSync(tempUpload); } catch {}
    }
  }

  if (method === 'GET' && pathname === '/api/excel/export') {
    const db = readDb();
    const stamp = new Date().toISOString().slice(0, 10);
    const buf = generateWorkbookBuffer(db);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="Export_Suivi_Bar_${stamp}.xlsx"`,
      'Content-Length': buf.length
    });
    res.end(buf);
    return;
  }

  if (method === 'GET' && pathname === '/api/backup/download') {
    const db = readDb();
    const buf = Buffer.from(JSON.stringify(db, null, 2), 'utf8');
    const stamp = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="Sauvegarde_Suivi_Bar_${stamp}.json"`,
      'Content-Length': buf.length
    });
    return res.end(buf);
  }

  sendJson(res, 404, { error: 'Route API introuvable.' });
}

async function startServer() {
  await seedFromExcelIfNeeded();
  const server = http.createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0];
    try {
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname);
      } else {
        serveStatic(req, res, req.url || '/');
      }
    } catch (err) {
      console.error(err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: err.message || 'Erreur interne du serveur.' });
      }
    }
  });

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Suivi Bar Pro actif sur http://127.0.0.1:${PORT}`);
  });
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer, handleApi, ensureDirs, DB_PATH, computeProductStats, computeInventoryPreview, readDb, writeDb };

