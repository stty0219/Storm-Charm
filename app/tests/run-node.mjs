// Node runner: node app/tests/run-node.mjs   (exit code 1 on any failure)
import { runAll } from './all.js';

const result = await runAll((line) => console.log(line));
process.exit(result.failed === 0 ? 0 : 1);
