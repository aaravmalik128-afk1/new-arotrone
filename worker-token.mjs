// Mint a worker token: node worker-token.mjs <label>
// Prints the token once. Arow must save it straight into its own vault (pw/worker_<label>) and never show it.
import { mintToken } from './workers.js';
const label = String(process.argv[2] || 'worker').replace(/[^a-z0-9_-]/gi, '').slice(0, 30) || 'worker';
console.log(mintToken(label));
