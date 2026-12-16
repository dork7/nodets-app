// Loaded into the production build with `node --require`. It replaces only what lies
// outside the app: GitHub (sent to the mock server) and the MongoDB connection.
const mongoose = require('mongoose');

mongoose.connect = async () => mongoose;

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
 const url = new URL(typeof input === 'string' ? input : input.url);
 if (url.hostname !== 'github.com' && url.hostname !== 'api.github.com') return realFetch(input, init);
 return realFetch(`${process.env.MOCK_GITHUB_URL}${url.pathname}${url.search}`, init);
};
