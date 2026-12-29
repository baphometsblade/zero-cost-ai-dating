/* ==========================================================================
   Zero Cost AI Dating — what Supabase runs

   A few lines on purpose. The server is server/main.mjs in this repository, and
   this fetches it from GitHub at one named commit, so what is running can
   always be read: GET /api/health answers with the commit.

   COMMIT is filled in when it is deployed, never here. See docs/SERVER.md.
   ========================================================================== */

import { main } from 'https://raw.githubusercontent.com/baphometsblade/zero-cost-ai-dating/COMMIT/server/main.mjs';

const build = 'COMMIT';

Deno.serve(main({
  env: (name: string) => Deno.env.get(name),
  build,
  // Something begun and not waited for is still finished: closing a chat for an age, say.
  later: (work: Promise<unknown>) => (globalThis as any).EdgeRuntime?.waitUntil(work),
  voices: [
    'https://zero-cost-ai-dating.vercel.app/data/voices/',
    `https://raw.githubusercontent.com/baphometsblade/zero-cost-ai-dating/${build}/public/data/voices/`
  ],
  // From this commit first. The site changes a face the moment it is merged,
  // and photos of the new one would be kept beside photos of the old.
  faces: [
    `https://raw.githubusercontent.com/baphometsblade/zero-cost-ai-dating/${build}/public/img/faces/`,
    'https://zero-cost-ai-dating.vercel.app/img/faces/'
  ]
}) as Deno.ServeHandler);
