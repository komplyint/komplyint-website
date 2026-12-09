import type { Lang } from '@/lib/commercial'
import Arrow from '@/components/Arrow'

export const freeToolsCopy: Record<Lang, {nav: string; jump: string; title: string; intro: string; product: string; description: string; examples: string[]; action: string; disclaimer: string}> = {
  fi: {
    nav: 'Maksuttomat työkalut',
    jump: 'Käytä maksuttomia yritystyökaluja',
    title: 'Maksuttomat työkalut yrityksesi arkeen.',
    intro: 'Tee laskelmia itse, suoraan selaimessa. Ei rekisteröitymistä eikä maksukorttia.',
    product: 'Talous ja verotus',
    description: 'Komplasku auttaa yrityksen verolaskelmien ja määräaikojen hahmottamisessa.',
    examples: ['ALV-laskenta', 'Yhteisöveroarvio', 'ALV:n määräajat'],
    action: 'Avaa Komplasku',
    disclaimer: 'Laskelmat ovat arvioita, eivät viranomaispäätöksiä tai veroilmoituksia.'
  },
  en: {
    nav: 'Free tools',
    jump: 'Use free business tools',
    title: 'Free tools for everyday business.',
    intro: 'Make calculations yourself, directly in your browser. No registration or payment card required.',
    product: 'Finance and taxation',
    description: 'Komplasku helps you estimate business taxes and understand VAT deadlines.',
    examples: ['VAT calculations', 'Corporate tax estimate', 'VAT deadlines'],
    action: 'Open Komplasku',
    disclaimer: 'Calculations are estimates, not official tax decisions or tax returns.'
  },
  sv: {
    nav: 'Kostnadsfria verktyg',
    jump: 'Använd kostnadsfria företagsverktyg',
    title: 'Kostnadsfria verktyg för företagets vardag.',
    intro: 'Gör beräkningar direkt i webbläsaren. Ingen registrering eller betalkort behövs.',
    product: 'Ekonomi och beskattning',
    description: 'Komplasku hjälper dig att uppskatta företagets skatter och förstå momsens tidsfrister.',
    examples: ['Momsberäkning', 'Uppskattning av samfundsskatt', 'Momsens tidsfrister'],
    action: 'Öppna Komplasku',
    disclaimer: 'Beräkningarna är uppskattningar, inte myndighetsbeslut eller skattedeklarationer.'
  }
}

export default function FreeBusinessTools({lang}: {lang: Lang}) {
  const t = freeToolsCopy[lang]
  return (
    <section className="kc-section kc-free-tools" id="free-business-tools" aria-labelledby="kc-free-tools-title">
      <div className="kc-shell kc-free-layout">
        <div className="kc-free-intro">
          <h2 id="kc-free-tools-title">{t.title}</h2>
          <p>{t.intro}</p>
          <p className="kc-free-disclaimer">{t.disclaimer}</p>
        </div>
        <a className="kc-product-card kc-product-finance" href="https://lasku.komplyint.fi/">
          <div className="kc-product-head">
            <span className="kc-product-icon" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="4" y="2.5" width="16" height="19" rx="3"/><path d="M7.5 6.5h9M7.5 11h2m5 0h2m-9 4h2m5 0h2m-9 3.5h2m5 0h2"/>
              </svg>
            </span>
            <span>{t.product}</span><span className="kc-family-signature"><i aria-hidden="true"/>Komplyint</span>
          </div>
          <h3>Komplasku</h3>
          <p>{t.description}</p>
          <ul className="kc-product-examples">{t.examples.map(item => <li key={item}>{item}</li>)}</ul>
          <span className="kc-product-action">{t.action}<span className="kc-product-arrow"><Arrow /></span></span>
        </a>
      </div>
    </section>
  )
}
