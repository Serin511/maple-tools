import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePotentialCode, decodePotentialCode } from '../potential-code.mjs';
import { migratePotentialPrices, normalizePotentialSettings } from '../potential-settings.mjs';
import { COST_DEFAULT, HAT_STATS, PART_LABELS, STATS, mulberry32, primeAtomList } from '../potential-engine.mjs';

const LEVELS = Object.keys(COST_DEFAULT).map(Number);
const PARTS = Object.keys(PART_LABELS);
// Every stat price key the settings module accepts, derived from its own validation.
const PRICE_KEYS = [...STATS, 'HP', 'ALL'].flatMap(stat => Array.from({ length: 60 }, (_, value) => `${stat}_${value}`))
  .filter(key => Object.keys(migratePotentialPrices({ [`u:${key}`]: '1' })).length);
const INVALID = /코드가 올바르지 않습니다/;

// Independent implementation of the documented check characters: a polynomial hash modulo 3833.
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function checkOf(data) {
  let hash = [...'maple-tools/potential'].reduce((value, char) => (value * 21 + char.charCodeAt(0)) % 3833, 0);
  for (const char of data) hash = (hash * 21 + ALPHABET.indexOf(char)) % 3833;
  return ALPHABET[Math.floor(hash / 62)] + ALPHABET[hash % 62];
}
function frame(bits) {
  let value = BigInt(`0b1${bits}`);
  let data = '';
  for (; value > 0n; value /= 62n) data = ALPHABET[Number(value % 62n)] + data;
  return data + checkOf(data);
}

// Codes keep numeric values, not their spelling, and omit blank stat price entries.
function comparable(settings) {
  const walk = value => Array.isArray(value) ? value.map(walk)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]))
      : (typeof value === 'string' && value !== '' && !Number.isNaN(Number(value))) || typeof value === 'number' ? Number(value) + 0 : value;
  const normalized = normalizePotentialSettings(settings);
  return walk({ ...normalized, statPrices: Object.fromEntries(Object.entries(normalized.statPrices).filter(([, value]) => value !== '')) });
}
const roundTrip = settings => decodePotentialCode(encodePotentialCode(settings));

const sample = {
  level: 250, part: 'hat', itemPriceEok: '2.85', fee: '5', pity: '42', floorEok: '', primeCostEok: '6.5',
  miracle: true, autoExclude: false, tripleReset: true, primeOn: true, primeFixed: 'CD2', pityMode: 'campaign',
  costs: { epic: '', unique: '40000000', legend: 50000000 },
  statPrices: {
    'u:STR_14': '0.5', 'u:STR_17': '1.5', 'u:STR_20': '3', 'u:LUK_39': '1200', 'u:HP_14': 0, 'u:ALL_30': '12.25',
    'l:STR_14': '0.5', 'l:STR_17': '2', 'l:INT_12': '7', 'u:DEX_12': '', 'l:ALL_18': '1e-7',
  },
  hatRows: [
    { cd: 6, statMin: 13.5, stat: 'ALL', price: '30' },
    { cd: 2, statMin: 0, stat: 'DEX', price: '' },
    { cd: 4, statMin: 26, stat: 'LUK', price: '123456789.25' },
  ],
  gloveRows: [],
  accPrices: { drop2: '3', meso2: '', dropmeso: 0.25, dm3: '1E3' },
};

test('the default inputs fit in a short alphanumeric code and restore exactly', () => {
  const code = encodePotentialCode();
  assert.match(code, /^[0-9A-Za-z]+$/);
  assert.ok(code.length <= 10, `default code is ${code.length} characters`);
  assert.deepEqual(decodePotentialCode(code), normalizePotentialSettings());
});

test('every input survives a round trip, including blanks, hidden rows and prices for other levels', () => {
  const restored = roundTrip(sample);
  assert.deepEqual(comparable(restored), comparable(sample));
  assert.equal(restored.floorEok, '');
  assert.equal(restored.costs.epic, '');
  assert.equal(restored.hatRows[1].stat, 'DEX', 'A companion stat hidden by a zero minimum is still restored.');
  assert.deepEqual(restored.gloveRows, []);
  assert.equal(restored.statPrices['l:INT_12'], '7', 'Prices entered for another level are kept.');
  assert.equal(Object.hasOwn(restored.statPrices, 'u:DEX_12'), false);
  assert.equal(decodePotentialCode(`  ${encodePotentialCode(sample).replace(/(.{7})/g, '$1\n')} `).level, 250, 'Whitespace from copying is ignored.');
});

test('every supported level, part, prime option and price cell can be encoded', () => {
  for (const level of LEVELS) for (const part of PARTS) {
    for (const primeFixed of ['auto', ...primeAtomList(part, level).map(atom => atom.key)]) {
      assert.equal(roundTrip({ level, part, primeOn: true, primeFixed }).primeFixed, primeFixed, `${level} ${part} ${primeFixed}`);
    }
  }
  assert.equal(PRICE_KEYS.length, 80);
  for (const level of LEVELS) {
    const statPrices = Object.fromEntries(PRICE_KEYS.flatMap((key, index) => [[`u:${key}`, String(index + 1)], [`l:${key}`, String(index / 4)]]));
    assert.deepEqual(comparable(roundTrip({ level, statPrices })), comparable({ level, statPrices }));
  }
});

test('random settings round trip through the code', () => {
  const rng = mulberry32(511);
  const pick = list => list[Math.floor(rng() * list.length)];
  const chance = probability => rng() < probability;
  const special = ['', '0', '3', '1.5', '0.05', '12.25', '120', '1e-7', '18000000', 7, 0.3, 1234567.891, '00012.500', '.5', '5.',
    '1E3', '+2', 1e21, '123456789012345678901234567890', 5e-324, 1.7976931348623157e308];
  const value = () => chance(0.5) ? pick(special)
    : chance(0.5) ? String(Math.floor(rng() * 10000) / 10 ** Math.floor(rng() * 4)) : rng() * 10 ** (rng() * 12 - 4);
  const rows = (kind, values, stats) => {
    if (chance(0.25)) return undefined;
    if (chance(0.15)) return [];
    if (chance(0.3)) return normalizePotentialSettings()[kind === 'cd' ? 'hatRows' : 'gloveRows'].map(row => ({ ...row, price: value() }));
    return Array.from({ length: Math.floor(rng() * 6) }, () => ({
      [kind]: pick(values), statMin: pick([0, 6, 7, 9, 10, 12, 13.5, 15, 18, 21, 26, '9', 0.25]), stat: pick(stats), price: value(),
    }));
  };
  for (let iteration = 0; iteration < 400; iteration++) {
    const level = pick(LEVELS);
    const part = pick(PARTS);
    const statPrices = {};
    for (const key of PRICE_KEYS) if (chance(0.25)) statPrices[`u:${key}`] = value();
    const legend = rng();
    for (const key of PRICE_KEYS) {
      const unique = statPrices[`u:${key}`];
      if (legend < 0.3) { if (unique !== undefined) statPrices[`l:${key}`] = unique; }
      else if (legend < 0.5) { if (unique !== undefined) statPrices[`l:${key}`] = chance(0.7) ? unique : value(); }
      else if (chance(0.25)) statPrices[`l:${key}`] = value();
    }
    const settings = {
      level, part, statPrices, itemPriceEok: value(), floorEok: value(), primeCostEok: value(),
      fee: pick(['', '0', '3', '5', 99.5, 100, '12.5', 101]), pity: pick(['', '0', '1', '35', 107, '107', '2.5']),
      miracle: chance(0.5), autoExclude: chance(0.5), tripleReset: chance(0.5), primeOn: chance(0.5),
      pityMode: pick(['single', 'campaign']), primeFixed: pick(['auto', ...primeAtomList(part, level).map(atom => atom.key)]),
      costs: Object.fromEntries(['epic', 'unique', 'legend'].filter(() => chance(0.5)).map(grade => [grade, value()])),
      hatRows: rows('cd', [2, 3, 4, 5, 6], HAT_STATS), gloveRows: rows('crit', [8, 16, 24], STATS),
      accPrices: Object.fromEntries(['drop2', 'meso2', 'dropmeso', 'dm3'].filter(() => chance(0.5)).map(key => [key, value()])),
    };
    const code = encodePotentialCode(settings);
    assert.match(code, /^[1-9A-Za-z][0-9A-Za-z]+$/);
    assert.deepEqual(comparable(decodePotentialCode(code)), comparable(settings), `iteration ${iteration}: ${code}`);
  }
});

test('blank price cells cost nothing and a copied legendary tab adds almost nothing', () => {
  const unique = {};
  for (const stat of STATS) [21, 24, 27, 30, 33].forEach((threshold, index) => { unique[`u:${stat}_${threshold}`] = String([1, 2.5, 6, 15, 40][index]); });
  const accPrices = { drop2: '3', meso2: '2', dropmeso: '2.5', dm3: '12' };
  const base = encodePotentialCode({ itemPriceEok: '2.8', pity: '35', statPrices: unique, accPrices });
  const copiedPrices = { ...unique, ...Object.fromEntries(Object.entries(unique).map(([key, value]) => [`l:${key.slice(2)}`, value])) };
  const copied = encodePotentialCode({ itemPriceEok: '2.8', pity: '35', statPrices: copiedPrices, accPrices });
  assert.ok(base.length <= 55, `20 prices and 4 accessory prices took ${base.length} characters`);
  assert.ok(copied.length <= base.length + 1, `copying the unique tab grew the code from ${base.length} to ${copied.length}`);
  assert.equal(encodePotentialCode({ statPrices: { 'u:STR_12': '', 'l:STR_12': '' } }), encodePotentialCode());
});

test('the check characters follow the documented hash', () => {
  for (const settings of [{}, sample]) {
    const code = encodePotentialCode(settings);
    assert.equal(code.slice(-2), checkOf(code.slice(0, -2)));
  }
});

test('every single-character typo and swap of neighbouring characters is rejected', () => {
  for (const code of [encodePotentialCode(), encodePotentialCode(sample)]) {
    for (let index = 0; index < code.length; index++) {
      for (const char of ALPHABET) {
        if (char === code[index]) continue;
        assert.throws(() => decodePotentialCode(code.slice(0, index) + char + code.slice(index + 1)), INVALID, `${index}:${char}`);
      }
    }
    // Swaps inside the data part are always detected; the check characters are covered by the typos above.
    for (let index = 0; index + 1 < code.length - 2; index++) {
      if (code[index] === code[index + 1]) continue;
      const swapped = code.slice(0, index) + code[index + 1] + code[index] + code.slice(index + 2);
      assert.throws(() => decodePotentialCode(swapped), INVALID, `swap ${index}`);
    }
    for (let index = 0; index < code.length; index++) {
      assert.throws(() => decodePotentialCode(code.slice(0, index) + code.slice(index + 1)), INVALID, `delete ${index}`);
    }
  }
});

test('random damage is almost always rejected and never crashes the decoder', () => {
  const rng = mulberry32(20261130);
  const code = encodePotentialCode(sample);
  let accepted = 0;
  for (let attempt = 0; attempt < 3000; attempt++) {
    const chars = [...code];
    for (let edit = 0; edit < 2 + Math.floor(rng() * 4); edit++) chars[Math.floor(rng() * chars.length)] = ALPHABET[Math.floor(rng() * 62)];
    try { decodePotentialCode(chars.join('')); accepted++; }
    catch (error) { assert.match(error.message, INVALID); }
  }
  assert.ok(accepted <= 3, `${accepted} damaged codes were accepted`);
});

test('malformed codes, other versions and oversized input are rejected with readable errors', () => {
  for (const blank of ['', '   ', null, undefined]) assert.throws(() => decodePotentialCode(blank), /코드를 입력해 주세요/);
  for (const text of ['abc-def', 'abc_def', '가나다', 'abc.def']) assert.throws(() => decodePotentialCode(text), /영문 대소문자와 숫자만/);
  const code = encodePotentialCode(sample);
  for (const text of ['A', 'AB', 'ABC', `0${code}`, code.slice(0, -1), `${code}A`, 'A'.repeat(10_001)]) {
    assert.throws(() => decodePotentialCode(text), INVALID, text.slice(0, 20));
  }
  assert.throws(() => decodePotentialCode(frame(`010${'0'.repeat(40)}`)), /지원하지 않는 버전/);
  for (const bits of ['1', `1${'0'.repeat(200)}`, `1${'1'.repeat(200)}`, '1'.repeat(80)]) {
    assert.throws(() => decodePotentialCode(frame(bits)), INVALID, bits.slice(0, 12));
  }
});
