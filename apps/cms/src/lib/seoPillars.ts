/**
 * SEO pillar articles (EN + TH) for Learn — cashback, earn/save, shopping, card rewards.
 * Seeded into Payload via `npm run seed:seo-pillars -w @gogocash/cms`.
 * Landing should render FAQ blocks with the JSON-LD from `faqJsonLd`.
 */

export type SeoFaq = { question: string; answer: string }

export type SeoPillarArticle = {
  slug: string
  locale: 'en' | 'th'
  title: string
  metaTitle: string
  metaDescription: string
  hubDesc: string
  categorySlug: string
  categoryTitle: string
  order: number
  featured: boolean
  faqs: SeoFaq[]
  content: string
}

export const SEO_PILLAR_CATEGORY = {
  slug: 'seo-pillars',
  title: 'SEO Pillars',
  description: 'High-intent bilingual hubs for cashback, earn/save, shopping, and card rewards.',
  order: 5,
} as const

function faqMarkdown(faqs: SeoFaq[]): string {
  return faqs
    .map((f) => `### ${f.question}\n\n${f.answer}`)
    .join('\n\n')
}

function articleBody(intro: string[], faqs: SeoFaq[], cta: string): string {
  return [
    ...intro,
    '',
    '## FAQ',
    '',
    faqMarkdown(faqs),
    '',
    '## Get started',
    '',
    cta,
  ].join('\n')
}

export function faqJsonLd(faqs: SeoFaq[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: f.answer,
      },
    })),
  }
}

export function articleJsonLd(article: SeoPillarArticle): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: article.title,
    description: article.metaDescription,
    inLanguage: article.locale,
    mainEntityOfPage: `https://learn.gogocash.co/${article.slug}`,
    author: {
      '@type': 'Organization',
      name: 'GoGoCash',
      url: 'https://gogocash.co/',
    },
    publisher: {
      '@type': 'Organization',
      name: 'GoGoCash',
      url: 'https://gogocash.co/',
      logo: {
        '@type': 'ImageObject',
        url: 'https://gogocash.co/android-chrome-512x512.png',
      },
    },
  }
}

const EN_CASHBACK_FAQS: SeoFaq[] = [
  {
    question: 'What is GoGoCash cashback?',
    answer:
      'GoGoCash tracks eligible online purchases through partner shops and rewards you with cashback you can withdraw after the tracking window.',
  },
  {
    question: 'Which shops offer cashback?',
    answer:
      'Popular partners include Shopee, Lazada, Agoda, and many more listed on the GoGoCash home Top Brands and shop directory.',
  },
  {
    question: 'How do I earn cashback in Thailand?',
    answer:
      'Open the shop from GoGoCash, complete a qualifying order, then wait for the merchant tracking window before cashback becomes withdrawable.',
  },
]

const TH_CASHBACK_FAQS: SeoFaq[] = [
  {
    question: 'แคชแบ็ก GoGoCash คืออะไร?',
    answer:
      'GoGoCash ติดตามการช้อปออนไลน์กับร้านพาร์ทเนอร์ แล้วคืนเงินให้คุณหลังหมดช่วงติดตามออเดอร์',
  },
  {
    question: 'ร้านไหนมีแคชแบ็กบ้าง?',
    answer:
      'เช่น Shopee, Lazada, Agoda และร้านอื่น ๆ ในหน้า Top Brands และไดเรกทอรีร้านของ GoGoCash',
  },
  {
    question: 'ได้แคชแบ็กในไทยได้อย่างไร?',
    answer:
      'เปิดร้านจาก GoGoCash สั่งซื้อตามเงื่อนไข รอช่วงติดตาม แล้วถอนเงินคืนได้เมื่อสถานะพร้อม',
  },
]

const EN_EARN_FAQS: SeoFaq[] = [
  {
    question: 'How can I earn and save with GoGoCash?',
    answer:
      'Shop through GoGoCash for cashback, complete Quest tasks for bonus points, and track pending rewards in Wallet.',
  },
  {
    question: 'Is GoGoCash free to use?',
    answer: 'Creating an account and browsing shops is free. You earn when purchasing through tracked partner links.',
  },
]

const TH_EARN_FAQS: SeoFaq[] = [
  {
    question: 'ได้เงินคืนและประหยัดกับ GoGoCash อย่างไร?',
    answer:
      'ช้อปผ่าน GoGoCash เพื่อรับแคชแบ็ก ทำเควสต์เพื่อคะแนนโบนัส และดูรางวัลที่รอใน Wallet',
  },
  {
    question: 'ใช้ GoGoCash ฟรีไหม?',
    answer: 'สมัครและดูร้านค้าฟรี คุณได้เงินคืนเมื่อซื้อผ่านลิงก์ติดตามของพาร์ทเนอร์',
  },
]

const EN_SHOP_FAQS: SeoFaq[] = [
  {
    question: 'Can I use GoGoCash for online shopping?',
    answer:
      'Yes. Start from GoGoCash, choose a partner shop, and complete checkout so your order can be tracked for cashback.',
  },
  {
    question: 'Does cashback work on mobile apps?',
    answer:
      'Many partners support app or web checkout after you activate from GoGoCash. Always start the trip from GoGoCash for tracking.',
  },
]

const TH_SHOP_FAQS: SeoFaq[] = [
  {
    question: 'ใช้ GoGoCash ช้อปออนไลน์ได้ไหม?',
    answer:
      'ได้ เริ่มจาก GoGoCash เลือกร้านพาร์ทเนอร์ แล้วชำระเงินให้ระบบติดตามออเดอร์เพื่อแคชแบ็ก',
  },
  {
    question: 'แคชแบ็กใช้กับแอปมือถือได้ไหม?',
    answer:
      'หลายร้านรองรับทั้งเว็บและแอป ควรเริ่มทริปจาก GoGoCash เสมอเพื่อการติดตาม',
  },
]

const EN_CARD_FAQS: SeoFaq[] = [
  {
    question: 'Does GoGoCash work with credit cards?',
    answer:
      'Yes. You can pay partner shops with your usual credit or debit card. GoGoCash cashback is separate from your bank card rewards and can stack when the merchant allows.',
  },
  {
    question: 'Is GoGoCash a credit card?',
    answer:
      'No. GoGoCash is a cashback platform, not a bank or credit card issuer. Card rewards still come from your bank; GoGoCash adds shop cashback on tracked purchases.',
  },
]

const TH_CARD_FAQS: SeoFaq[] = [
  {
    question: 'ใช้บัตรเครดิตกับ GoGoCash ได้ไหม?',
    answer:
      'ได้ จ่ายที่ร้านพาร์ทเนอร์ด้วยบัตรเครดิต/เดบิตตามปกติ แคชแบ็ก GoGoCash แยกจากแต้มบัตรธนาคาร และอาจซ้อนได้ตามเงื่อนไขร้าน',
  },
  {
    question: 'GoGoCash เป็นบัตรเครดิตหรือไม่?',
    answer:
      'ไม่ใช่ GoGoCash เป็นแพลตฟอร์มแคชแบ็ก ไม่ใช่ธนาคารหรือผู้ออกบัตร แต้มบัตรยังมาจากธนาคาร ส่วน GoGoCash เพิ่มเงินคืนจากการช้อปที่ติดตามได้',
  },
]

export const SEO_PILLAR_ARTICLES: SeoPillarArticle[] = [
  {
    slug: 'cashback',
    locale: 'en',
    title: 'Cashback in Thailand: Earn on Every Online Spend',
    metaTitle: 'Cashback Thailand | Earn Rewards with GoGoCash',
    metaDescription:
      'Learn how GoGoCash cashback works for Shopee, Lazada, Agoda and more. Shop, track, and withdraw rewards in Thailand.',
    hubDesc: 'How cashback works at top shops in Thailand and SEA.',
    categorySlug: SEO_PILLAR_CATEGORY.slug,
    categoryTitle: SEO_PILLAR_CATEGORY.title,
    order: 10,
    featured: true,
    faqs: EN_CASHBACK_FAQS,
    content: articleBody(
      [
        '# Cashback in Thailand: Earn on Every Online Spend',
        '',
        'GoGoCash helps you earn **cashback** when you shop online at partner brands. Open the store from GoGoCash, complete an eligible order, and track rewards until they are ready to withdraw.',
        '',
        '## Why shoppers use GoGoCash',
        '',
        '- Cashback rates on popular shops like Shopee, Lazada, and Agoda',
        '- Clear tracking windows and Wallet status',
        '- Quest bonuses for extra points while you shop',
      ],
      EN_CASHBACK_FAQS,
      '[Start shopping on GoGoCash](https://gogocash.co/) or [sign in](https://gogocash.co/login).',
    ),
  },
  {
    slug: 'cashback-th',
    locale: 'th',
    title: 'แคชแบ็กในไทย: ได้เงินคืนทุกการใช้จ่ายออนไลน์',
    metaTitle: 'แคชแบ็กไทย | ได้เงินคืนกับ GoGoCash',
    metaDescription:
      'รู้จักแคชแบ็ก GoGoCash สำหรับ Shopee Lazada Agoda และร้านอื่น ๆ ช้อป ติดตาม และถอนเงินคืนในไทย',
    hubDesc: 'วิธีรับแคชแบ็กจากร้านดังในไทยและ SEA',
    categorySlug: SEO_PILLAR_CATEGORY.slug,
    categoryTitle: SEO_PILLAR_CATEGORY.title,
    order: 11,
    featured: true,
    faqs: TH_CASHBACK_FAQS,
    content: articleBody(
      [
        '# แคชแบ็กในไทย: ได้เงินคืนทุกการใช้จ่ายออนไลน์',
        '',
        'GoGoCash ช่วยให้คุณได้**แคชแบ็ก**เมื่อช้อปออนไลน์กับร้านพาร์ทเนอร์ เปิดร้านจาก GoGoCash สั่งซื้อตามเงื่อนไข แล้วติดตามรางวัลจนกว่าจะถอนได้',
        '',
        '## ทำไมคนไทยใช้ GoGoCash',
        '',
        '- อัตราเงินคืนจากร้านยอดนิยม เช่น Shopee, Lazada, Agoda',
        '- ดูสถานะติดตามและ Wallet ได้ชัดเจน',
        '- โบนัสจากเควสต์ขณะช้อป',
      ],
      TH_CASHBACK_FAQS,
      '[เริ่มช้อปที่ GoGoCash](https://gogocash.co/) หรือ [เข้าสู่ระบบ](https://gogocash.co/login)',
    ),
  },
  {
    slug: 'earn-and-save',
    locale: 'en',
    title: 'Earn and Save: Cashback, Points, and Smarter Shopping',
    metaTitle: 'Earn and Save Online | GoGoCash Rewards',
    metaDescription:
      'Save money while you shop online. Earn GoGoCash cashback and Quest points, then withdraw when ready.',
    hubDesc: 'Stack cashback and Quest points to save more.',
    categorySlug: SEO_PILLAR_CATEGORY.slug,
    categoryTitle: SEO_PILLAR_CATEGORY.title,
    order: 20,
    featured: true,
    faqs: EN_EARN_FAQS,
    content: articleBody(
      [
        '# Earn and Save with GoGoCash',
        '',
        'Saving starts before checkout: activate a partner from GoGoCash, complete your order, and collect cashback plus optional Quest rewards.',
      ],
      EN_EARN_FAQS,
      '[Open Wallet](https://gogocash.co/wallet) or [start Quest](https://gogocash.co/quest).',
    ),
  },
  {
    slug: 'earn-and-save-th',
    locale: 'th',
    title: 'ได้เงินคืนและประหยัด: แคชแบ็ก คะแนน และการช้อปที่คุ้มกว่า',
    metaTitle: 'ได้เงินคืน ประหยัดออนไลน์ | GoGoCash',
    metaDescription:
      'ประหยัดขณะช้อปออนไลน์ รับแคชแบ็กและคะแนนเควสต์จาก GoGoCash แล้วถอนเมื่อพร้อม',
    hubDesc: 'ซ้อนแคชแบ็กกับคะแนนเควสต์เพื่อประหยัดมากขึ้น',
    categorySlug: SEO_PILLAR_CATEGORY.slug,
    categoryTitle: SEO_PILLAR_CATEGORY.title,
    order: 21,
    featured: true,
    faqs: TH_EARN_FAQS,
    content: articleBody(
      [
        '# ได้เงินคืนและประหยัดกับ GoGoCash',
        '',
        'เริ่มจากเปิดร้านพาร์ทเนอร์ใน GoGoCash สั่งซื้อ แล้วสะสมแคชแบ็กพร้อมรางวัลเควสต์',
      ],
      TH_EARN_FAQS,
      '[เปิด Wallet](https://gogocash.co/wallet) หรือ [เริ่มเควสต์](https://gogocash.co/quest)',
    ),
  },
  {
    slug: 'online-shopping',
    locale: 'en',
    title: 'Online Shopping with Cashback in Southeast Asia',
    metaTitle: 'Online Shopping Cashback | GoGoCash',
    metaDescription:
      'Shop online with cashback tracking. Start every purchase from GoGoCash for Shopee, Lazada, travel, and more.',
    hubDesc: 'Shop smarter with tracked partner links.',
    categorySlug: SEO_PILLAR_CATEGORY.slug,
    categoryTitle: SEO_PILLAR_CATEGORY.title,
    order: 30,
    featured: false,
    faqs: EN_SHOP_FAQS,
    content: articleBody(
      [
        '# Online Shopping with Cashback',
        '',
        'Whether you buy fashion, electronics, or travel, starting from GoGoCash keeps your trip trackable for rewards.',
      ],
      EN_SHOP_FAQS,
      '[Browse Top Brands](https://gogocash.co/).',
    ),
  },
  {
    slug: 'online-shopping-th',
    locale: 'th',
    title: 'ช้อปปิ้งออนไลน์พร้อมแคชแบ็กใน SEA',
    metaTitle: 'ช้อปปิ้งออนไลน์ แคชแบ็ก | GoGoCash',
    metaDescription:
      'ช้อปออนไลน์พร้อมติดตามแคชแบ็ก เริ่มทุกออเดอร์จาก GoGoCash สำหรับ Shopee Lazada ท่องเที่ยว และอื่น ๆ',
    hubDesc: 'ช้อปคุ้มด้วยลิงก์พาร์ทเนอร์ที่ติดตามได้',
    categorySlug: SEO_PILLAR_CATEGORY.slug,
    categoryTitle: SEO_PILLAR_CATEGORY.title,
    order: 31,
    featured: false,
    faqs: TH_SHOP_FAQS,
    content: articleBody(
      [
        '# ช้อปปิ้งออนไลน์พร้อมแคชแบ็ก',
        '',
        'ไม่ว่าแฟชั่น อิเล็กทรอนิกส์ หรือท่องเที่ยว การเริ่มจาก GoGoCash ช่วยให้ติดตามรางวัลได้',
      ],
      TH_SHOP_FAQS,
      '[ดู Top Brands](https://gogocash.co/)',
    ),
  },
  {
    slug: 'credit-card-rewards',
    locale: 'en',
    title: 'Credit Card Rewards and Cashback: How They Work Together',
    metaTitle: 'Credit Card Rewards + Cashback | GoGoCash',
    metaDescription:
      'Use your credit card at partner shops and still earn GoGoCash cashback. GoGoCash is not a bank card — it adds shop cashback on tracked buys.',
    hubDesc: 'Stack bank card perks with GoGoCash cashback.',
    categorySlug: SEO_PILLAR_CATEGORY.slug,
    categoryTitle: SEO_PILLAR_CATEGORY.title,
    order: 40,
    featured: false,
    faqs: EN_CARD_FAQS,
    content: articleBody(
      [
        '# Credit Card Rewards and GoGoCash Cashback',
        '',
        'Pay with your usual credit card at partner merchants. Bank rewards still come from your issuer; GoGoCash adds cashback when the shopping trip starts from our platform.',
        '',
        '> GoGoCash is not a credit card and does not issue bank products.',
      ],
      EN_CARD_FAQS,
      '[Shop with cashback](https://gogocash.co/).',
    ),
  },
  {
    slug: 'credit-card-rewards-th',
    locale: 'th',
    title: 'บัตรเครดิตและแคชแบ็ก: ใช้คู่กันอย่างไร',
    metaTitle: 'บัตรเครดิต แคชแบ็ก | GoGoCash',
    metaDescription:
      'ใช้บัตรเครดิตที่ร้านพาร์ทเนอร์แล้วยังได้แคชแบ็ก GoGoCash GoGoCash ไม่ใช่บัตรธนาคาร แต่เพิ่มเงินคืนจากการช้อปที่ติดตามได้',
    hubDesc: 'ซ้อนสิทธิ์บัตรธนาคารกับแคชแบ็ก GoGoCash',
    categorySlug: SEO_PILLAR_CATEGORY.slug,
    categoryTitle: SEO_PILLAR_CATEGORY.title,
    order: 41,
    featured: false,
    faqs: TH_CARD_FAQS,
    content: articleBody(
      [
        '# บัตรเครดิตและแคชแบ็ก GoGoCash',
        '',
        'จ่ายด้วยบัตรเครดิตตามปกติที่ร้านพาร์ทเนอร์ แต้ม/เครดิตเงินคืนจากธนาคารยังเป็นของธนาคาร ส่วน GoGoCash เพิ่มแคชแบ็กเมื่อเริ่มทริปจากแพลตฟอร์มของเรา',
        '',
        '> GoGoCash ไม่ใช่บัตรเครดิต และไม่ได้ออกผลิตภัณฑ์ของธนาคาร',
      ],
      TH_CARD_FAQS,
      '[ช้อปพร้อมแคชแบ็ก](https://gogocash.co/)',
    ),
  },
]
