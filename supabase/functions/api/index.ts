/* ==========================================================================
   Zero Cost AI Dating — what Supabase runs

   Six lines on purpose. The server is server/main.mjs in this repository, and
   this fetches it from GitHub at one named commit, so what is running can
   always be read: GET /api/health answers with the commit.

   COMMIT is filled in when it is deployed, never here. See docs/SERVER.md.
   ========================================================================== */

import { main } from 'https://raw.githubusercontent.com/baphometsblade/zero-cost-ai-dating/COMMIT/server/main.mjs';

const build = 'COMMIT';

Deno.serve(main({
  env: (name: string) => Deno.env.get(name),
  build,
  voices: [
    'https://zero-cost-ai-dating.vercel.app/data/voices/',
    `https://raw.githubusercontent.com/baphometsblade/zero-cost-ai-dating/${build}/public/data/voices/`
  ]
}) as Deno.ServeHandler);
