import { build } from 'esbuild';
await build({ entryPoints: ['app.js'], outfile: 'app.min.js', minify: true, legalComments: 'none' });
await build({ entryPoints: ['style.css'], outfile: 'style.min.css', minify: true, legalComments: 'none' });
console.log('minified app.min.js, style.min.css');
