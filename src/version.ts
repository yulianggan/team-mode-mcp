/**
 * Single source of truth for the package version.
 *
 * Reads `version` from package.json at runtime so dist/cli.js, MCP server
 * info, and any other consumers stay in sync without hand-editing multiple
 * constants on every release.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

function readPackageVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    let dir = here;
    for (let i = 0; i < 6; i++) {
      try {
        const raw = readFileSync(resolve(dir, 'package.json'), 'utf-8');
        const pkg = JSON.parse(raw) as { name?: string; version?: string };
        if (pkg.name === '@jessepwj/team-mode-mcp' && typeof pkg.version === 'string') {
          return pkg.version;
        }
      } catch {
        // not at this level — keep walking
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // fall through to fallback
  }
  return '0.0.0';
}

export const PACKAGE_VERSION: string = readPackageVersion();
