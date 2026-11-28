const s = "import { db } from '../forbidden/db'";
const t = `import { x } from '../forbidden/y'`;
const u = "const r = require('../forbidden/z')";
export const v = s + t + u;
