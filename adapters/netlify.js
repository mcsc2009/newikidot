import { createApp } from '../app/app.js';

const app = createApp();

// Netlify Functions v2：catch-all
export default (req) => app.fetch(req);
