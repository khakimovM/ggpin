import { OG_CARDS } from '../../../features/site/og/og-cards';
import { renderOg } from '../../../features/site/og/render-og';

// The share pictures (og:image), `/og/<page>-<language>.png`. All of them are drawn while the site
// is built and served as files; a name that is not in the list is a 404, so nobody can make the
// server draw anything.
export const dynamic = 'force-static';
export const dynamicParams = false;

export const generateStaticParams = () => OG_CARDS.map(({ file }) => ({ file }));

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const card = OG_CARDS.find((entry) => entry.file === file);
  return card === undefined ? new Response(null, { status: 404 }) : renderOg(card);
}
