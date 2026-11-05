/** `npm run reports:index` — rebuilds reports/README.md from the runs on disk. */
import { writeIndex } from './report.js';

await writeIndex();
console.log('reports/README.md updated');
