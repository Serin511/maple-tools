import { normalizePotentialSettings } from './potential-settings.mjs';

/* 잠재능력 장사 입력 ↔ 영문·숫자 코드.
   정규화한 입력을 비트 단위로 압축해 base62로 적고, 끝의 두 글자에 문자 단위 검사값을 둔다.
   아래 표·기본값·칸 순서는 코드 형식의 일부다. 엔진 기본값이 바뀌어도 고치지 말고,
   형식을 바꿀 때는 VERSION을 올리고 이전 버전 해석을 유지한다. */
const VERSION = 0;
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
// 검사값은 62² 미만의 최대 소수 3833을 법으로, 그 원시근 21을 밑으로 하는 다항 해시다.
// 글자 하나의 오타와 데이터 부분(검사값 앞)의 두 글자 자리바꿈은 항상 검출하고, 그 밖의 손상은 약 1/3833만 통과한다.
const CHECK_MOD = 3833;
const CHECK_BASE = 21;
const CHECK_LENGTH = 2;
const CHECK_SEED = [...'maple-tools/potential'].reduce((hash, char) => (hash * CHECK_BASE + char.charCodeAt(0)) % CHECK_MOD, 0);
const MAX_CODE_LENGTH = 10_000;
const MAX_UINT_BITS = 64;

const LEVELS = [140, 160, 200, 250];
const PARTS = ['acc', 'belt', 'hat', 'glove', 'shoes', 'cape', 'top', 'bottom', 'heart'];
const FLAGS = ['miracle', 'autoExclude', 'tripleReset', 'primeOn'];
const DEFAULTS = { itemPriceEok: '3', fee: '3', pity: '0', floorEok: '1.5', primeCostEok: '7' };
const PRIME_KEYS = ['auto', 'STR', 'DEX', 'INT', 'LUK', 'ALL', 'HP', 'CD1', 'CD2', 'CRIT', 'DROP', 'MESO'];
const COST_GRADES = ['epic', 'unique', 'legend'];
const DEFAULT_COSTS = {
  140: { epic: 16000000, unique: 34000000, legend: 40000000 },
  160: { epic: 17000000, unique: 36125000, legend: 42500000 },
  200: { epic: 18000000, unique: 38250000, legend: 45000000 },
  250: { epic: 20000000, unique: 42500000, legend: 50000000 },
};
const PRICE_STATS = ['STR', 'DEX', 'INT', 'LUK', 'HP'];
const STAT_THRESHOLDS = [12, 14, 15, 17, 18, 20, 21, 23, 24, 26, 27, 30, 33, 36, 39];
const ALL_THRESHOLDS = [18, 21, 24, 27, 30];
const ROW_SPECS = {
  hatRows: { kind: 'cd', values: [2, 3, 4, 5, 6], stats: ['STR', 'DEX', 'INT', 'LUK', 'ALL'] },
  gloveRows: { kind: 'crit', values: [8, 16, 24], stats: ['STR', 'DEX', 'INT', 'LUK'] },
};
const DEFAULT_ROW_STAT_MINS = [12, 0, 0];
const ACC_KEYS = ['drop2', 'meso2', 'dropmeso', 'dm3'];

// 선택한 레벨의 가격표에 보이는 칸을 앞에 둬서 일반적인 입력의 칸 간격을 0에 가깝게 만든다.
// 다른 레벨에서 입력해 숨겨진 가격도 뒤쪽 칸으로 함께 보존한다.
const PRICE_SLOTS = new Map(LEVELS.map(level => {
  const keys = (stats, all) => [
    ...PRICE_STATS.flatMap(stat => stats.map(value => `${stat}_${value}`)),
    ...all.map(value => `ALL_${value}`),
  ];
  const visible = level === 250
    ? keys(STAT_THRESHOLDS.filter(value => value !== 12), ALL_THRESHOLDS)
    : keys([12, 15, 18, 21, 24, 27, 30, 33, 36], ALL_THRESHOLDS.slice(0, 4));
  return [level, [...visible, ...keys(STAT_THRESHOLDS, ALL_THRESHOLDS).filter(key => !visible.includes(key))]];
}));

const invalid = () => new Error('코드가 올바르지 않습니다. 빠지거나 잘못 입력한 글자가 없는지 확인해 주세요.');
const width = count => (count - 1).toString(2).length;
const sameNumber = (a, b) => a !== '' && b !== '' && Number(a) === Number(b);

function position(value, list) {
  const index = list.indexOf(value);
  if (index < 0) throw new Error(`코드로 저장할 수 없는 입력입니다: ${value}`);
  return index;
}

function bitWriter() {
  let bits = '';
  const fixed = (value, size) => { bits += value.toString(2).padStart(size, '0'); };
  return {
    fixed,
    flag: value => fixed(value ? 1 : 0, 1),
    choice: (value, list) => fixed(position(value, list), width(list.length)),
    // order차 지수 골롬 부호: 작은 수일수록 짧다.
    uint(value, order = 0) {
      const shifted = (BigInt(value) + (1n << BigInt(order))).toString(2);
      bits += '0'.repeat(shifted.length - 1 - order) + shifted;
    },
    get bits() { return bits; },
  };
}

function bitReader(bits) {
  let offset = 0;
  const take = size => {
    if (offset + size > bits.length) throw invalid();
    offset += size;
    return bits.slice(offset - size, offset);
  };
  const fixed = size => parseInt(take(size), 2);
  const uint = (order = 0) => {
    let zeros = 0;
    while (take(1) === '0') if (++zeros > MAX_UINT_BITS) throw invalid();
    return BigInt(`0b1${take(zeros + order)}`) - (1n << BigInt(order));
  };
  const below = limit => {
    const value = uint();
    if (value >= BigInt(limit)) throw invalid();
    return Number(value);
  };
  return {
    uint, below,
    flag: () => take(1) === '1',
    pick(list) {
      const index = fixed(width(list.length));
      if (index >= list.length) throw invalid();
      return list[index];
    },
    // 항목마다 최소 1비트를 쓰므로 남은 비트보다 많은 개수는 손상이다.
    count: () => below(bits.length - offset + 1),
    done: () => offset === bits.length,
  };
}

// 0 이상의 유한수를 가수 × 10^지수로 적는다. Number의 최단 표기를 기준으로 하므로
// 계산에 쓰는 값은 정확히 복원하고, '1.50'과 '1.5' 같은 표기 차이는 남기지 않는다.
function writeNumber(out, value) {
  const [, whole, fraction = '', power = '0'] = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(Number(value)));
  const digits = (whole + fraction).replace(/^0+/, '');
  const mantissa = digits.replace(/0+$/, '');
  const exponent = mantissa ? Number(power) - fraction.length + digits.length - mantissa.length : 0;
  out.uint(exponent < 0 ? -2 * exponent - 1 : 2 * exponent);
  out.uint(BigInt(mantissa || 0), 1);
}

function readNumber(input) {
  const zigzag = input.uint();
  const exponent = zigzag % 2n ? -(zigzag + 1n) / 2n : zigzag / 2n;
  const value = Number(`${input.uint(1)}e${exponent}`);
  if (!Number.isFinite(value)) throw invalid();
  return String(value);
}

function writeOptional(out, value) {
  out.flag(value !== '');
  if (value !== '') writeNumber(out, value);
}
const readOptional = input => input.flag() ? readNumber(input) : '';

function writeWithDefault(out, value, fallback) {
  const custom = !sameNumber(value, fallback);
  out.flag(custom);
  if (custom) writeOptional(out, value);
}
const readWithDefault = (input, fallback) => input.flag() ? readOptional(input) : fallback;

function priceEntries(prices, grade, slots) {
  return slots.flatMap((key, index) => {
    const value = prices[`${grade}:${key}`];
    return value === undefined || value === '' ? [] : [[index, value]];
  });
}

// 입력한 칸만 (앞 칸과의 간격, 값)으로 적는다. reference에 같은 칸이 있으면 같은 값 여부를 1비트로 적는다.
function writePrices(out, entries, reference = new Map()) {
  out.uint(entries.length);
  let previous = -1;
  for (const [index, value] of entries) {
    out.uint(index - previous - 1);
    previous = index;
    if (reference.has(index)) {
      const same = sameNumber(value, reference.get(index));
      out.flag(same);
      if (same) continue;
    }
    writeNumber(out, value);
  }
}

function readPrices(input, slots, reference = new Map()) {
  const entries = new Map();
  let previous = -1;
  for (let count = input.below(slots.length + 1); count > 0; count--) {
    previous += 1 + input.below(slots.length - previous - 1);
    entries.set(previous, reference.has(previous) && input.flag() ? reference.get(previous) : readNumber(input));
  }
  return entries;
}

// 레전드리 가격은 유니크 탭을 복사해 일부만 고치는 경우가 많다.
// 같은 칸 구성이면 칸 위치를 생략하고, 모두 같은 값이면 1비트만 쓴다.
function writeLegendPrices(out, legend, unique) {
  const reference = new Map(unique);
  const sameSlots = legend.length === unique.length && legend.every(([index]) => reference.has(index));
  out.flag(sameSlots);
  if (!sameSlots) return writePrices(out, legend, reference);
  const copied = legend.every(([index, value]) => sameNumber(value, reference.get(index)));
  out.flag(copied);
  if (copied) return;
  for (const [index, value] of legend) {
    const same = sameNumber(value, reference.get(index));
    out.flag(same);
    if (!same) writeNumber(out, value);
  }
}

function readLegendPrices(input, slots, unique) {
  if (!input.flag()) return readPrices(input, slots, unique);
  if (input.flag()) return new Map(unique);
  return new Map([...unique].map(([index, value]) => [index, input.flag() ? value : readNumber(input)]));
}

// 기본 3개 조합의 조건을 그대로 두면 판매가만 적는다.
function writeRows(out, rows, { kind, values, stats }) {
  const untouched = rows.length === DEFAULT_ROW_STAT_MINS.length && rows.every((row, index) =>
    row[kind] === values[index] && row.statMin === DEFAULT_ROW_STAT_MINS[index] && row.stat === 'STR');
  out.flag(untouched);
  if (!untouched) out.uint(rows.length);
  for (const row of rows) {
    if (!untouched) {
      out.choice(row[kind], values);
      writeNumber(out, row.statMin);
      out.choice(row.stat, stats);
    }
    writeOptional(out, row.price);
  }
}

function readRows(input, { kind, values, stats }) {
  if (input.flag()) {
    return DEFAULT_ROW_STAT_MINS.map((statMin, index) => ({ [kind]: values[index], statMin, stat: 'STR', price: readOptional(input) }));
  }
  return Array.from({ length: input.count() }, () => ({
    [kind]: input.pick(values), statMin: readNumber(input), stat: input.pick(stats), price: readOptional(input),
  }));
}

function checkCode(data) {
  let hash = CHECK_SEED;
  for (const char of data) hash = (hash * CHECK_BASE + ALPHABET.indexOf(char)) % CHECK_MOD;
  return ALPHABET[Math.floor(hash / ALPHABET.length)] + ALPHABET[hash % ALPHABET.length];
}

// 맨 앞에 1비트를 붙여 앞쪽 0비트도 base62 변환 뒤에 보존한다.
function toBase62(bits) {
  let value = BigInt(`0b1${bits}`);
  let text = '';
  for (; value > 0n; value /= 62n) text = ALPHABET[Number(value % 62n)] + text;
  return text;
}

function fromBase62(text) {
  let value = 0n;
  for (const char of text) value = value * 62n + BigInt(ALPHABET.indexOf(char));
  return value.toString(2).slice(1);
}

/** 현재 입력 전체를 영문 대소문자·숫자 코드로 만든다. */
export function encodePotentialCode(value) {
  const settings = normalizePotentialSettings(value);
  const out = bitWriter();
  out.uint(VERSION);
  out.choice(settings.level, LEVELS);
  out.choice(settings.part, PARTS);
  for (const key of FLAGS) out.flag(settings[key]);
  out.flag(settings.pityMode === 'campaign');
  for (const [key, fallback] of Object.entries(DEFAULTS)) writeWithDefault(out, settings[key], fallback);
  out.uint(position(settings.primeFixed, PRIME_KEYS));
  for (const grade of COST_GRADES) writeWithDefault(out, settings.costs[grade], DEFAULT_COSTS[settings.level][grade]);
  const slots = PRICE_SLOTS.get(settings.level);
  const unique = priceEntries(settings.statPrices, 'u', slots);
  writePrices(out, unique);
  writeLegendPrices(out, priceEntries(settings.statPrices, 'l', slots), unique);
  for (const [key, spec] of Object.entries(ROW_SPECS)) writeRows(out, settings[key], spec);
  for (const key of ACC_KEYS) writeOptional(out, settings.accPrices[key]);
  const data = toBase62(out.bits);
  return data + checkCode(data);
}

/** 코드를 검사한 뒤 normalizePotentialSettings 형식의 입력으로 되돌린다. 손상된 코드는 Error를 던진다. */
export function decodePotentialCode(code) {
  const text = String(code ?? '').replace(/\s+/g, '');
  if (!text) throw new Error('불러올 코드를 입력해 주세요.');
  if (!/^[0-9A-Za-z]+$/.test(text)) throw new Error('코드에는 영문 대소문자와 숫자만 사용할 수 있습니다.');
  if (text.length > MAX_CODE_LENGTH) throw invalid();
  const data = text.slice(0, -CHECK_LENGTH);
  if (!data || data[0] === '0' || checkCode(data) !== text.slice(-CHECK_LENGTH)) throw invalid();

  const input = bitReader(fromBase62(data));
  if (input.uint() !== BigInt(VERSION)) throw new Error('이 페이지에서 지원하지 않는 버전의 코드입니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.');
  const level = input.pick(LEVELS);
  const settings = { level, part: input.pick(PARTS) };
  for (const key of FLAGS) settings[key] = input.flag();
  settings.pityMode = input.flag() ? 'campaign' : 'single';
  for (const [key, fallback] of Object.entries(DEFAULTS)) settings[key] = readWithDefault(input, fallback);
  settings.primeFixed = PRIME_KEYS[input.below(PRIME_KEYS.length)];
  settings.costs = Object.fromEntries(COST_GRADES.map(grade => [grade, readWithDefault(input, DEFAULT_COSTS[level][grade])]));
  const slots = PRICE_SLOTS.get(level);
  const unique = readPrices(input, slots);
  const legend = readLegendPrices(input, slots, unique);
  settings.statPrices = Object.fromEntries([
    ...[...unique].map(([index, value]) => [`u:${slots[index]}`, value]),
    ...[...legend].map(([index, value]) => [`l:${slots[index]}`, value]),
  ]);
  for (const [key, spec] of Object.entries(ROW_SPECS)) settings[key] = readRows(input, spec);
  settings.accPrices = Object.fromEntries(ACC_KEYS.map(key => [key, readOptional(input)]));
  if (!input.done()) throw invalid();
  return normalizePotentialSettings(settings);
}
