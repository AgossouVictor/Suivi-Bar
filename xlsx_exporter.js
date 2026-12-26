'use strict';
const zlib = require('zlib');

// Standard CRC32 for ZIP archive
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const rawBuf = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0x5421, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, compBuf);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0x5421, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);

    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function xmlEsc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colName(idx0) {
  let n = idx0 + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function buildWorksheetXml(title, headers, rows) {
  const widths = headers.map((h) => Math.max(12, String(h).length + 4));
  for (const row of rows) {
    row.forEach((val, ci) => {
      if (ci < widths.length) {
        widths[ci] = Math.min(42, Math.max(widths[ci], String(val ?? '').length + 3));
      }
    });
  }

  let colsXml = '<cols>';
  widths.forEach((w, i) => {
    colsXml += `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
  });
  colsXml += '</cols>';

  const cellXml = (r1, c0, val, styleId) => {
    const ref = `${colName(c0)}${r1}`;
    if (typeof val === 'number' && Number.isFinite(val)) {
      return `<c r="${ref}" s="${styleId}"><v>${val}</v></c>`;
    }
    return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t>${xmlEsc(val ?? '')}</t></is></c>`;
  };

  let sheetData = '<sheetData>';
  sheetData += `<row r="1">${cellXml(1, 0, title, 1)}</row>`;
  sheetData += `<row r="3">${headers.map((h, i) => cellXml(3, i, h, 2)).join('')}</row>`;
  rows.forEach((row, idx) => {
    const rNum = 4 + idx;
    sheetData += `<row r="${rNum}">${row.map((v, c0) => cellXml(rNum, c0, v, typeof v === 'number' ? 3 : 0)).join('')}</row>`;
  });
  sheetData += '</sheetData>';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  ${sheetData}
</worksheet>`;
}

function generateWorkbookBuffer(data) {
  const sheets = [];

  sheets.push({
    name: 'Parametres',
    title: 'BASE DES PRODUITS',
    headers: ['Code', 'Désignation', 'Format', 'Btlles/Casier', 'Prix Achat Casier', 'Prix Vente', 'Stock Initial', 'Seuil Alerte', 'Statut'],
    rows: (data.products || []).map((p) => [
      p.code, p.name, p.format, Number(p.bottlesPerCrate || 0), Number(p.refCratePrice || 0),
      Number(p.salePrice || 0), Number(p.initialStock || 0), Number(p.alertThreshold || 0), p.status
    ])
  });

  sheets.push({
    name: 'Achats',
    title: 'HISTORIQUE DES ACHATS',
    headers: ['Date', 'Produit', 'Casiers', 'Bouteilles', 'Prix Casier', 'Montant Total', 'Fournisseur'],
    rows: (data.purchases || []).map((a) => [
      a.date, a.product, Number(a.crates || 0), Number(a.bottles || 0),
      Number(a.cratePrice || 0), Number(a.totalAmount || 0), a.supplier || ''
    ])
  });

  const invRows = [];
  for (const inv of (data.inventories || [])) {
    for (const it of (inv.items || [])) {
      invRows.push([
        inv.id, inv.dateDebut, inv.dateFin, it.product, Number(it.openingStock || 0),
        Number(it.purchasesQty || 0), Number(it.availableStock || 0), Number(it.physicalStock || 0),
        Number(it.soldQty || 0), Number(it.revenue || 0), Number(it.cmp || 0), Number(it.cogs || 0), Number(it.margin || 0)
      ]);
    }
  }
  sheets.push({
    name: 'Inventaires',
    title: 'HISTORIQUE DES INVENTAIRES VALIDÉS',
    headers: ['ID', 'Début', 'Fin', 'Produit', 'Stock Début', 'Achats', 'Dispo', 'Physique', 'Vendu', 'CA', 'CMP', 'Coût CMP', 'Marge'],
    rows: invRows
  });

  sheets.push({
    name: 'Ventes_Periodes',
    title: 'PÉRIODES DE VENTES ENREGISTRÉES (INVENTAIRES)',
    headers: ['ID Période', 'Début', 'Fin', 'Qté Vendue', 'CA Global', 'Coût CMP', 'Marge Brute', 'Date Enreg.'],
    rows: (data.salesPeriods || []).map((vp) => [
      vp.id, vp.dateDebut, vp.dateFin, Number(vp.totalQty || 0), Number(vp.totalRevenue || 0),
      Number(vp.totalCogs || 0), Number(vp.totalMargin || 0), vp.savedAt || ''
    ])
  });

  sheets.push({
    name: 'Suivi_Serveuses',
    title: 'SUIVI INDÉPENDANT DES SERVEUSES',
    headers: ['Date', 'Serveuse', 'CA Journalier', 'Observation'],
    rows: (data.waitressSales || []).map((sv) => [sv.date, sv.waitress, Number(sv.amount || 0), sv.note || ''])
  });

  sheets.push({
    name: 'Depenses',
    title: 'REGISTRE DES DÉPENSES',
    headers: ['Date', 'Désignation', 'Catégorie', 'Montant', 'Mode', 'Observation'],
    rows: (data.expenses || []).map((dp) => [dp.date, dp.label, dp.category, Number(dp.amount || 0), dp.paymentMode, dp.note || ''])
  });

  const totCA = (data.salesPeriods || []).reduce((s, p) => s + Number(p.totalRevenue || 0), 0);
  const totCogs = (data.salesPeriods || []).reduce((s, p) => s + Number(p.totalCogs || 0), 0);
  const totAch = (data.purchases || []).reduce((s, a) => s + Number(a.totalAmount || 0), 0);
  const totDep = (data.expenses || []).reduce((s, d) => s + Number(d.amount || 0), 0);
  const totSrv = (data.waitressSales || []).reduce((s, w) => s + Number(w.amount || 0), 0);
  sheets.push({
    name: 'Synthese',
    title: 'SYNTHÈSE FINANCIÈRE GLOBALE',
    headers: ['Indicateur', 'Montant'],
    rows: [
      ['CA Global (Inventaires)', totCA],
      ['Coût des Ventes (CMP)', totCogs],
      ['Marge Brute (Inventaires)', totCA - totCogs],
      ['Total Dépenses', totDep],
      ['Résultat Net après Dépenses', totCA - totCogs - totDep],
      ['Total Achats (Flux)', totAch],
      ['Cumul Indépendant Serveuses', totSrv]
    ]
  });

  const files = [];
  files.push({
    name: '[Content_Types].xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n  ')}
</Types>`
  });

  files.push({
    name: '_rels/.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  });

  files.push({
    name: 'xl/workbook.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('\n    ')}
  </sheets>
</workbook>`
  });

  files.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n  ')}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  });

  files.push({
    name: 'xl/styles.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="#,##0"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="10"/><name val="Segoe UI"/></font>
    <font><b/><sz val="13"/><color rgb="FF14223D"/><name val="Segoe UI"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Segoe UI"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF14223D"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
  </cellXfs>
</styleSheet>`
  });

  sheets.forEach((s, i) => {
    files.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: buildWorksheetXml(s.title, s.headers, s.rows)
    });
  });

  return buildZip(files);
}

module.exports = { generateWorkbookBuffer };
