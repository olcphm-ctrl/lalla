// policy.js — filter keep/drop policy shared by gen-rc.js, gen-filter.js, check-config.js.
// Source of truth: src/filter-policy.json (dropGroups) + src/catalog.json.
// Usage: const P = require('./policy.js');
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

const policy = JSON.parse(fs.readFileSync(path.join(SRC, 'filter-policy.json'), 'utf8'));
const catalog = JSON.parse(fs.readFileSync(path.join(SRC, 'catalog.json'), 'utf8'));
const geo = JSON.parse(fs.readFileSync(path.join(SRC, 'geo.json'), 'utf8'));

const dropGroupIds = new Set(policy.dropGroups || []);
const catalogIds = new Set(catalog.f.map(r => r[0]));

// Ids listed in any dropped group. Unknown ids in a group are kept here anyway
// so we can flag them in checks.
const droppedIds = new Set();
for (const g of catalog.g) {
  if (!dropGroupIds.has(g[0])) continue;
  for (const id of g[3]) droppedIds.add(id);
}

// Every dropped id must exist in catalog; every kept catalog filter must not be dropped.
const droppedNotInCatalog = [...droppedIds].filter(id => !catalogIds.has(id));
const keptFilters = catalog.f.filter(r => !droppedIds.has(r[0]));
const keptIds = new Set(keptFilters.map(r => r[0]));
const droppedFilters = catalog.f.filter(r => droppedIds.has(r[0]));

const keptGroups = catalog.g
  .filter(g => !dropGroupIds.has(g[0]))
  .map(g => ({
    id: g[0],
    vi: g[1],
    en: g[2] || g[1],
    filterIds: g[3].filter(id => keptIds.has(id)),
    removedFromGroup: g[3].filter(id => !keptIds.has(id)),
  }));

const droppedGroups = catalog.g
  .filter(g => dropGroupIds.has(g[0]))
  .map(g => ({ id: g[0], vi: g[1], en: g[2] || g[1], filterIds: g[3].slice() }));

const keptPicker = catalog.p.filter(id => keptIds.has(id));

module.exports = {
  ROOT, SRC, policy, catalog, geo,
  dropGroupIds, droppedIds, droppedNotInCatalog,
  keptFilters, keptIds, droppedFilters,
  keptGroups, droppedGroups, keptPicker,
};
