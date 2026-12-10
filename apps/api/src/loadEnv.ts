// Loads configuration before any other module reads process.env.
// `npm start` runs the API with apps/api as the working directory, so a plain `dotenv/config`
// never saw the repository-root .env (where .env.example tells people to put it). Load both:
// apps/api/.env (or the current folder) first, then the repository root. Existing variables win.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ quiet: true } as dotenv.DotenvConfigOptions);
dotenv.config({ path: path.resolve(here, '../../../.env'), quiet: true } as dotenv.DotenvConfigOptions);
