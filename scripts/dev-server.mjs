// Development server entrypoint. Defaults to 3000 and can be overridden with
// CLASSMEMOS_DEV_PORT or PORT.
const port = process.env.CLASSMEMOS_DEV_PORT || process.env.PORT || '3000';
process.env.PORT = port;
await import('../server/index.js');
