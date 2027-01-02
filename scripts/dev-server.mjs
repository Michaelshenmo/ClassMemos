// Development server entrypoint. Uses a non-privileged default port that is
// less likely to collide with Windows/Hyper-V excluded port ranges than 3000.
const port = process.env.CLASSMEMOS_DEV_PORT || process.env.PORT || '3300';
process.env.PORT = port;
await import('../server/index.js');
