'use strict';
// Sector classification from maintained CoinGecko category lists (never from the ticker alone).
// Each sector lists candidate CoinGecko category ids; the first ones that exist are used.
const SECTORS = [
  ['Meme Coins', ['meme-token']],
  ['Artificial Intelligence', ['artificial-intelligence']],
  ['Solana Ecosystem', ['solana-ecosystem']],
  ['Ethereum Ecosystem', ['ethereum-ecosystem']],
  ['Bitcoin Ecosystem', ['bitcoin-ecosystem']],
  ['DeFi', ['decentralized-finance-defi']],
  ['Layer 1', ['layer-1']],
  ['Layer 2', ['layer-2']],
  ['Gaming and Metaverse', ['gaming', 'metaverse']],
  ['RWA', ['real-world-assets-rwa']],
  ['DePIN', ['depin']],
  ['Infrastructure', ['infrastructure']],
  ['Exchange Tokens', ['exchange-based-tokens']],
  ['Payments', ['payment-solutions']],
  ['Privacy', ['privacy-coins']]
];
const NEW = 'New Listings', OTHER = 'Others / Unclassified';
const NAMES = [...SECTORS.map((s) => s[0]), NEW, OTHER];

// asset symbol -> sectors, applying manual corrections first. `isNew` adds New Listings.
function sectorsOf(asset, cat, overrides, isNew) {
  const base = String(asset).split('@')[0];
  const out = new Set(overrides[asset] || overrides[base] || cat[base] || []);
  if (isNew) out.add(NEW);
  if (!out.size) out.add(OTHER);
  return [...out];
}
module.exports = { SECTORS, NAMES, NEW, OTHER, sectorsOf };
