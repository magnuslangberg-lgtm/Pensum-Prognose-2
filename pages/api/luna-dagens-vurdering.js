import Anthropic from '@anthropic-ai/sdk';
import { avvisUvedkommende } from '../../lib/apiVern';
import { LUNA_MODELL, byggVurderingInstruks, tolkVurderingSvar } from '../../lib/luna';
import { analyserDagens, sammenlignDagensMotNy, byggVurderingGrunnlag } from '../../lib/dagensPortefolje';

// Utkast til «Vår vurdering» og «Hvorfor vi anbefaler ny portefølje». Tallgrunnlaget regnes
// ut på nytt her fra posisjonene, så det som sendes til modellen er tall og posisjonsnavn.
const INSTRUKS = byggVurderingInstruks();

export const config = { api: { bodyParser: { sizeLimit: '256kb' } } };

export default async function handler(req, res) {
  if (avvisUvedkommende(req, res, 'luna-vurdering', 10)) return;
  const b = req.body || {};
  const analyse = analyserDagens(b.posisjoner, b.plattformAvkastning);
  if (!analyse) return res.status(400).json({ error: 'Legg inn posisjoner i dagens portefølje først.' });
  const ny = b.ny && typeof b.ny === 'object' ? b.ny : null;
  const motNy = ny ? sammenlignDagensMotNy(analyse, {
    pensumBelop: Number(ny.pensumBelop) || 0,
    pensumKlasser: (Array.isArray(ny.pensumKlasser) ? ny.pensumKlasser : []).slice(0, 8).map((k) => ({ name: String(k?.name || '').slice(0, 30), value: Number(k?.value) || 0 })),
    pensumProdukter: Math.max(0, Math.min(60, Math.round(Number(ny.pensumProdukter) || 0))),
    pensumAvkastning: Number.isFinite(Number(ny.pensumAvkastning)) && ny.pensumAvkastning !== null ? Number(ny.pensumAvkastning) : null,
    beholdt: analyse.beholdtePosisjoner,
  }) : null;
  const grunnlag = byggVurderingGrunnlag(analyse, motNy, { risikoprofil: b.risikoprofil, horisont: b.horisont });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'AI-tjenesten er ikke konfigurert.' });

  try {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const response = await client.beta.messages.create({
      model: process.env.ANTHROPIC_LUNA_MODEL || LUNA_MODELL, max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: [{ type: 'text', text: INSTRUKS, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: `Tallgrunnlag:\n${JSON.stringify(grunnlag)}` }],
    });
    if (response.stop_reason === 'refusal') return res.status(200).json({ kort: [], punkter: [], merknad: 'Luna kunne ikke skrive utkast til denne porteføljen.' });
    const text = response.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    return res.status(200).json(tolkVurderingSvar(text));
  } catch (error) {
    console.error('Luna-vurdering feilet:', error);
    return res.status(500).json({ error: 'Luna kunne ikke skrive utkast.' });
  }
}
