// Menu.js: "Refresh all formulas" must not leave cells empty when it fails midway.
const test = require('node:test');
const assert = require('node:assert');
const {load} = require('./harness');

function sheet(env, formulas) {
  const ranges = formulas.map(f => {
    const r = {formula: f, getFormula: () => r.formula, setFormula: v => (r.formula = v), getDisplayValue: () => '1'};
    return r;
  });
  const finder = {useRegularExpression: () => finder, matchFormulaText: () => finder, findAll: () => ranges};
  env.ctx.SpreadsheetApp.getActive = () => ({createTextFinder: () => finder, toast: () => {}});
  return ranges;
}

test('menu: formulas are restored when the refresh fails between clear and re-entry', () => {
  const env = load(['Config.js', 'Lib.js', 'Auth.js', 'Menu.js']);
  const formulas = ['=GN_ASSETS()', '=GN_METRIC("BTC","/market/price_usd_close",A1)'];
  const ranges = sheet(env, formulas);
  env.ctx.SpreadsheetApp.flush = () => {
    throw new Error('Exceeded maximum execution time');
  };
  assert.throws(() => env.ctx.gnRefreshAll(), /execution time/);
  assert.deepStrictEqual(ranges.map(r => r.formula), formulas);
});

test('menu: a normal refresh re-enters every formula', () => {
  const env = load(['Config.js', 'Lib.js', 'Auth.js', 'Menu.js']);
  const formulas = ['=GN_ASSETS()'];
  const ranges = sheet(env, formulas);
  assert.strictEqual(env.ctx.gnRefreshAll(), 1);
  assert.deepStrictEqual(ranges.map(r => r.formula), formulas);
});

test('menu: one formula failing to re-enter does not stop the others', () => {
  const env = load(['Config.js', 'Lib.js', 'Auth.js', 'Menu.js']);
  const formulas = ['=GN_ASSETS()', '=GN_ASSETS(5)', '=GN_ASSETS(9)'];
  const ranges = sheet(env, formulas);
  const set = ranges[0].setFormula;
  ranges[0].setFormula = v => {
    if (v) throw new Error('protected range');
    set(v);
  };
  assert.throws(() => env.ctx.gnRefreshAll(), /Could not re-enter 1/);
  assert.deepStrictEqual(ranges.slice(1).map(r => r.formula), formulas.slice(1));
});
