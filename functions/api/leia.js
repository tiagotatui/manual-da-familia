// Leia — assistente do Manual da Família (Cloudflare Pages Function)
// Responde SOMENTE com base no manual.json publicado junto com o site.
// Variáveis de ambiente no Cloudflare:
//   GROQ_API_KEY  (obrigatória) — chave da Groq
//   GROQ_MODEL    (opcional)    — modelo; padrão abaixo

const MODELOS = ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'];
const SECRETARIA = '(44) 3236-8001';
const STOP = new Set('a o e de da do das dos em no na nos nas um uma para por com que como qual quais quando onde meu minha meus minhas filho filha filhos posso pode tem ter se sobre ao aos eu voce vocês voces escola colegio é ou mais isso esta essa este ja já sao são preciso'.split(' '));

const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function relevantes(manual, pergunta, n = 6) {
  const termos = norm(pergunta).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(t => t.length > 2 && !STOP.has(t));
  const pont = manual.map(m => {
    const cab = norm(m.t + ' ' + m.k);
    const corpo = norm(m.txt);
    let p = 0;
    for (const t of termos) {
      const r = t.slice(0, Math.max(4, t.length - 2));
      if (cab.includes(r)) p += 3;
      if (corpo.includes(r)) p += 1;
    }
    return { m, p };
  }).sort((a, b) => b.p - a.p);
  return pont.filter(x => x.p > 0).slice(0, n).map(x => x.m);
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});

export async function onRequestPost({ request, env }) {
  if (!env.GROQ_API_KEY) return json({ erro: 'sem_chave' }, 503);

  let corpo;
  try { corpo = await request.json(); } catch { return json({ erro: 'json' }, 400); }
  const pergunta = String(corpo.q || '').trim().slice(0, 400);
  if (!pergunta) return json({ erro: 'vazio' }, 400);
  const historico = Array.isArray(corpo.hist) ? corpo.hist.slice(-4) : [];

  const res = await fetch(new URL('/manual.json', request.url));
  const manual = await res.json();

  // usa a pergunta + última pergunta anterior para achar os temas
  const anterior = historico.filter(h => h.role === 'user').map(h => h.content).slice(-1).join(' ');
  let temas = relevantes(manual, pergunta + ' ' + anterior);
  if (temas.length < 3) temas = temas.concat(relevantes(manual, anterior).filter(t => !temas.includes(t))).slice(0, 6);

  const indice = manual.map(m => `${m.id}: ${m.t}`).join('\n');
  const trechos = temas.map(m => `### [${m.id}] ${m.t} (${m.cat})\n${m.txt}`).join('\n\n');

  const sistema = `Você é a Leia, assistente virtual do Manual da Família do Colégio Adventista do Paraná (Colégio FAP).
Fale com pais e responsáveis em português do Brasil, com carinho, clareza e frases curtas.

REGRAS OBRIGATÓRIAS:
1. Responda SOMENTE com informações que estão nos TRECHOS DO MANUAL abaixo. Nunca invente regras, datas, valores, nomes, telefones ou horários.
2. Se a resposta não estiver nos trechos, diga com gentileza que essa informação não está no Manual da Família e oriente a falar com a secretaria pelo telefone ${SECRETARIA}. Nesse caso, "encontrado" deve ser false.
3. Se a pergunta não tiver relação com a escola (ex.: receitas, piadas, política, outros assuntos), explique que você só tira dúvidas sobre o Manual da Família. "encontrado" = false.
4. Não dê opiniões, não faça julgamentos sobre famílias, alunos ou funcionários e não trate de casos individuais: para isso, oriente procurar o SOE/SOP ou a secretaria.
5. Respostas com no máximo 5 frases ou uma lista curta. Pode usar **negrito** para destacar o essencial.
6. Ao final, indique de 1 a 3 temas (ids) de onde tirou a resposta.

Responda APENAS com um JSON válido neste formato:
{"resposta": "texto para o pai", "temas": ["id1","id2"], "encontrado": true}

ÍNDICE DE TEMAS DO MANUAL (id: título):
${indice}

TRECHOS DO MANUAL:
${trechos || '(nenhum trecho relacionado foi encontrado)'}`;

  const mensagens = [{ role: 'system', content: sistema }];
  for (const h of historico) {
    if ((h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string') {
      mensagens.push({ role: h.role, content: h.content.slice(0, 800) });
    }
  }
  mensagens.push({ role: 'user', content: pergunta });

  const modelos = env.GROQ_MODEL ? [env.GROQ_MODEL, ...MODELOS] : MODELOS;
  let ultimoErro = '';
  for (const model of modelos) {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: mensagens, temperature: 0.2, max_tokens: 600, response_format: { type: 'json_object' } })
    });
    if (!r.ok) { ultimoErro = `${model}: ${r.status}`; continue; }
    const dados = await r.json();
    let saida;
    try { saida = JSON.parse(dados.choices?.[0]?.message?.content || '{}'); } catch { saida = {}; }
    const ids = new Set(manual.map(m => m.id));
    const temasOk = (Array.isArray(saida.temas) ? saida.temas : []).filter(id => ids.has(id)).slice(0, 3)
      .map(id => ({ id, t: manual.find(m => m.id === id).t }));
    return json({
      resposta: String(saida.resposta || '').slice(0, 1500),
      temas: temasOk,
      encontrado: saida.encontrado !== false && !!saida.resposta
    });
  }
  return json({ erro: 'ia_indisponivel', detalhe: ultimoErro }, 502);
}

export async function onRequestGet() {
  return json({ ok: true, servico: 'Leia — Manual da Família' });
}
