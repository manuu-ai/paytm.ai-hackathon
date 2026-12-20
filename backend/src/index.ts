import { app } from './app';
import { config } from './config';
import { migrate } from './migrate';

await migrate();
app.listen(config.port, () => console.log(`Moment Cover API on :${config.port} (demo=${config.demoMode}, llm=${config.anthropicKey ? 'claude' : 'templates'})`));
