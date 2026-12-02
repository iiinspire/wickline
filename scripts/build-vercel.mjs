import { cp, mkdir } from 'node:fs/promises';

const output = 'dist/site';
await mkdir(output, { recursive: true });
await cp('public', output, { recursive: true });
await cp('docs/Wickline-demo.mp4', output + '/demo.mp4');
await cp('docs/Wickline-terminal.mp4', output + '/terminal.mp4');
