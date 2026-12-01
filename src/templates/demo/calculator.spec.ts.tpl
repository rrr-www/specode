// A spec in specode is an ordinary test file — no special syntax.
// What makes it a *spec* is the lock: specode pins this file's content hash
// in .specode.lock.json, so changing behavior silently means changing this
// file silently — and `specode check` refuses to let that pass.
//
// This file uses node:test, the runner built into Node.js, so the demo
// needs no test framework at all (`node --test` can run it in a TS-ready
// project — but you do not need to run it for the exercises).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, divide } from './calculator.js';

test('add adds two numbers', () => {
  assert.equal(add(2, 3), 5);
  assert.equal(add(-1, 1), 0);
});

test('divide divides two numbers', () => {
  assert.equal(divide(6, 3), 2);
});

// Exercise 4 in specode-demo/README.md asks: what SHOULD divide(1, 0) do?
// Whatever you decide — throw, return Infinity, return null — write it here
// as a test, re-lock, and the decision becomes part of the contract.
