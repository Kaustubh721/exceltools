import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { explainSqlError } from '../../src/core/duckdb';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : /\.ts$/.test(f.name) ? [join(dir, f.name)] : []));

describe('workers', () => {
  it('are all started in the one place that puts them under the page\'s policy', () => {
    const starts = files('src').filter((f) => /new \w*Worker\(|\?worker'|\?worker"/.test(readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '')));
    expect(starts.map((f) => f.replace(/\\/g, '/'))).toEqual(['src/core/sealed-worker.ts']);
  });
});

describe('explainSqlError', () => {
  it('names what working offline rules out, and passes other messages on', () => {
    expect(explainSqlError("Invalid Error: NetworkError: Failed to load 'http://x.test/a.csv'.")).toContain('web addresses');
    expect(explainSqlError("Invalid Error: Opening file 'http://x.test/a.csv' failed with error: x")).toContain('web addresses');
    expect(explainSqlError('Catalog Error: "json_extract" exists in the json extension')).toContain('the "json" add-on');
    expect(explainSqlError('Catalog Error: Table with name bill does not exist!')).toBe('Catalog Error: Table with name bill does not exist!');
  });
});
