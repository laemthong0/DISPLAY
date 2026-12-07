/* Catalog contract for the grid and the assisted-sale picker (A:I or compact A:B). */
const DisplayCatalog = (() => {
  const text = value => String(value ?? '').trim();
  function price(value) {
    const digits = String(value).replace(/,/g, '').replace(/[^\d.-]/g, '');
    return digits && Number.isFinite(Number(digits))
      ? Number(digits).toLocaleString('th-TH', {maximumFractionDigits: 2}) : text(value);
  }
  function amount(value) {
    const normalized = text(value).replace(/[๐-๙]/g, c => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(c)))
      .replace(/[฿,\s]/g,'').replace(/บาท|บ\./g,'').replace(/\.$/,'');
    return /^\d+(?:\.\d+)?$/.test(normalized) ? Number(normalized) : NaN;
  }
  function discount(item) {
    const regular = amount(item?.price), sale = amount(item?.discountPrice);
    return Number.isFinite(sale) && sale > 0 && !(sale >= regular) ? price(sale) : '';
  }
  function hidden(value) {
    const status = text(value).toLowerCase().replace(/\s+/g, '');
    return /ซ่อน|ไม่แสดง|hidden/.test(status) || ['hide','false','no','n','0','off','ปิด'].includes(status);
  }
  function parse(rows) {
    const body = String(rows[0]?.[0]).includes('ชื่อ') ? rows.slice(1) : rows;
    const compact = !body.some(r => [2,3,4,5,6].some(i => text(r[i]))) && body.some(r => text(r[0]) && text(r[1]));
    return body.filter(r => text(r[0]) && (compact ? text(r[1]) : !hidden(r[5]))).map(r => ({
      name: text(r[0]), detail: compact ? '' : text(r[1]), price: price(r[compact ? 1 : 2]),
      discountPrice: compact ? '' : price(r[8]), unit: compact ? '' : text(r[3]),
      image: compact ? '' : text(r[4]), status: compact ? '' : text(r[5]),
      subCategory: compact ? '' : text(r[6]), specialBadge: compact ? '' : text(r[7])
    }));
  }
  function photo(raw) {
    const value = text(raw).replace(/^=IMAGE\(\s*"([^"]+)".*$/i, '$1');
    try {
      const url = new URL(value.startsWith('//') ? 'https:' + value : value);
      if (!['https:', 'http:'].includes(url.protocol)) return '';
      if (['drive.google.com','docs.google.com'].includes(url.hostname)) {
        const id = url.searchParams.get('id') || url.pathname.match(/\/d\/([^/]+)/)?.[1];
        if (id && /^[\w-]+$/.test(id)) return 'https://drive.google.com/thumbnail?sz=w900&id=' + id;
      }
      return url.href;
    } catch { return ''; }
  }
  async function fingerprint(sheetId, sheet, item) {
    const fields = ['name','detail','price','discountPrice','unit','image','status','subCategory','specialBadge'];
    const bytes = new TextEncoder().encode(JSON.stringify([sheetId, sheet, ...fields.map(k => item[k])]));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
  }
  const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2,'0')).join('');
  return {parse, price, amount, discount, hidden, photo, fingerprint, nonce};
})();
