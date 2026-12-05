// Version 1: IDs are language-independent and immutable once published.
export type Language = 'en' | 'uk' | 'ru';
export type Labels = Record<Language, string>;
export interface Question { id: string; section: number; kind: 'text'|'paragraph'|'single'|'multi'; label: Labels; required: boolean; other: boolean; options?: {id:string;label:Labels}[]; exclusive?: string }
export const SURVEY_VERSION = 1;
export const QUESTIONS: Question[] = [
  {
    "id": "q1",
    "section": 0,
    "kind": "text",
    "label": {
      "ru": "В какой стране и городе вы сейчас проживаете?",
      "uk": "У якій країні та місті ви зараз проживаєте?",
      "en": "Which country and city do you currently live in?"
    },
    "required": true,
    "other": false
  },
  {
    "id": "q2",
    "section": 0,
    "kind": "single",
    "label": {
      "ru": "Как давно вы занимаетесь созданием UGC-контента?",
      "uk": "Як давно ви займаєтеся створенням UGC-контенту?",
      "en": "How long have you been creating UGC content?"
    },
    "required": true,
    "other": false,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Только начинаю",
          "uk": "Тільки починаю",
          "en": "Just starting"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "Менее 3 месяцев",
          "uk": "Менше 3 місяців",
          "en": "Less than 3 months"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "3–6 месяцев",
          "uk": "3–6 місяців",
          "en": "3–6 months"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "6–12 месяцев",
          "uk": "6–12 місяців",
          "en": "6–12 months"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "1–2 года",
          "uk": "1–2 роки",
          "en": "1–2 years"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "Более 2 лет",
          "uk": "Понад 2 роки",
          "en": "More than 2 years"
        }
      }
    ]
  },
  {
    "id": "q3",
    "section": 0,
    "kind": "single",
    "label": {
      "ru": "Является ли UGC вашим основным источником дохода?",
      "uk": "Чи є UGC вашим основним джерелом доходу?",
      "en": "Is UGC your main source of income?"
    },
    "required": true,
    "other": false,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Да, основной",
          "uk": "Так, основне",
          "en": "Yes, my main income"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "Дополнительный источник дохода",
          "uk": "Додаткове джерело доходу",
          "en": "An additional source of income"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "Преимущественно работаю по бартеру",
          "uk": "Переважно працюю за бартером",
          "en": "Mostly gifted / barter collaborations"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "Пока не зарабатываю на UGC",
          "uk": "Поки не заробляю на UGC",
          "en": "Not earning from UGC yet"
        }
      }
    ]
  },
  {
    "id": "q4",
    "section": 1,
    "kind": "multi",
    "label": {
      "ru": "Какие платформы вы используете для поиска клиентов?",
      "uk": "Які платформи ви використовуєте для пошуку клієнтів?",
      "en": "Which platforms do you use to find clients?"
    },
    "required": true,
    "other": true,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Instagram",
          "uk": "Instagram",
          "en": "Instagram"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "Threads",
          "uk": "Threads",
          "en": "Threads"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "TikTok",
          "uk": "TikTok",
          "en": "TikTok"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "Telegram",
          "uk": "Telegram",
          "en": "Telegram"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "Facebook",
          "uk": "Facebook",
          "en": "Facebook"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "LinkedIn",
          "uk": "LinkedIn",
          "en": "LinkedIn"
        }
      },
      {
        "id": "o7",
        "label": {
          "ru": "Специализированные UGC-платформы",
          "uk": "Спеціалізовані UGC-платформи",
          "en": "Dedicated UGC platforms"
        }
      },
      {
        "id": "o8",
        "label": {
          "ru": "Биржи фриланса",
          "uk": "Фриланс-біржі",
          "en": "Freelance marketplaces"
        }
      }
    ]
  },
  {
    "id": "q5",
    "section": 1,
    "kind": "multi",
    "label": {
      "ru": "Как вы чаще всего находите клиентов?",
      "uk": "Як ви найчастіше знаходите клієнтів?",
      "en": "How do you usually find clients?"
    },
    "required": true,
    "other": true,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Самостоятельно пишу брендам и бизнесам",
          "uk": "Самостійно пишу брендам і бізнесам",
          "en": "I reach out to brands and businesses"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "Публикую свои работы в социальных сетях",
          "uk": "Публікую свої роботи в соціальних мережах",
          "en": "I share my work on social media"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "Откликаюсь на объявления о сотрудничестве",
          "uk": "Відгукуюся на оголошення про співпрацю",
          "en": "I respond to collaboration listings"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "Клиенты самостоятельно находят меня",
          "uk": "Клієнти самі знаходять мене",
          "en": "Clients find me directly"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "Через специализированные маркетплейсы",
          "uk": "Через спеціалізовані маркетплейси",
          "en": "Through dedicated marketplaces"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "Через знакомых и рекомендации",
          "uk": "Через знайомих і рекомендації",
          "en": "Through personal connections and referrals"
        }
      },
      {
        "id": "o7",
        "label": {
          "ru": "Через агентства",
          "uk": "Через агенції",
          "en": "Through agencies"
        }
      }
    ]
  },
  {
    "id": "q6",
    "section": 1,
    "kind": "single",
    "label": {
      "ru": "Какой способ поиска приносит вам больше всего реальных сотрудничеств?",
      "uk": "Який спосіб пошуку приносить вам найбільше реальних співпраць?",
      "en": "Which method leads to the most actual collaborations?"
    },
    "required": true,
    "other": true,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Самостоятельные обращения к бизнесу",
          "uk": "Самостійні звернення до бізнесу",
          "en": "Reaching out to businesses"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "Входящие предложения от бизнеса",
          "uk": "Вхідні пропозиції від бізнесу",
          "en": "Inbound offers from businesses"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "Отклики на объявления",
          "uk": "Відгуки на оголошення",
          "en": "Responding to listings"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "Специализированные платформы",
          "uk": "Спеціалізовані платформи",
          "en": "Dedicated platforms"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "Рекомендации и знакомства",
          "uk": "Рекомендації та знайомства",
          "en": "Referrals and personal connections"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "Повторные заказы от клиентов",
          "uk": "Повторні замовлення від клієнтів",
          "en": "Repeat client orders"
        }
      },
      {
        "id": "o7",
        "label": {
          "ru": "Пока нет эффективного способа",
          "uk": "Поки немає ефективного способу",
          "en": "No effective method yet"
        }
      }
    ]
  },
  {
    "id": "q7",
    "section": 1,
    "kind": "single",
    "label": {
      "ru": "Сколько времени в неделю вы тратите на поиск новых клиентов?",
      "uk": "Скільки часу на тиждень ви витрачаєте на пошук нових клієнтів?",
      "en": "How much time per week do you spend finding new clients?"
    },
    "required": true,
    "other": false,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Менее 1 часа",
          "uk": "Менше 1 години",
          "en": "Less than 1 hour"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "1–3 часа",
          "uk": "1–3 години",
          "en": "1–3 hours"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "4–5 часов",
          "uk": "4–5 годин",
          "en": "4–5 hours"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "6–10 часов",
          "uk": "6–10 годин",
          "en": "6–10 hours"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "11–20 часов",
          "uk": "11–20 годин",
          "en": "11–20 hours"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "Более 20 часов",
          "uk": "Понад 20 годин",
          "en": "More than 20 hours"
        }
      },
      {
        "id": "o7",
        "label": {
          "ru": "Не занимаюсь активным поиском",
          "uk": "Не займаюся активним пошуком",
          "en": "Not actively looking"
        }
      }
    ]
  },
  {
    "id": "q8",
    "section": 1,
    "kind": "single",
    "label": {
      "ru": "Скольким потенциальным клиентам вы самостоятельно написали за последние 30 дней?",
      "uk": "Скільком потенційним клієнтам ви самостійно написали за останні 30 днів?",
      "en": "How many potential clients did you reach out to in the last 30 days?"
    },
    "required": true,
    "other": false,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Ни одному",
          "uk": "Жодному",
          "en": "None"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "1–10",
          "uk": "1–10",
          "en": "1–10"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "11–30",
          "uk": "11–30",
          "en": "11–30"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "31–50",
          "uk": "31–50",
          "en": "31–50"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "51–100",
          "uk": "51–100",
          "en": "51–100"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "Более 100",
          "uk": "Понад 100",
          "en": "More than 100"
        }
      }
    ]
  },
  {
    "id": "q9",
    "section": 1,
    "kind": "single",
    "label": {
      "ru": "Сколько сотрудничеств с бизнесами у вас состоялось за последние 30 дней?",
      "uk": "Скільки співпраць із бізнесами у вас відбулося за останні 30 днів?",
      "en": "How many collaborations with businesses did you have in the last 30 days?"
    },
    "required": true,
    "other": false,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Ни одного",
          "uk": "Жодної",
          "en": "None"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "1–2",
          "uk": "1–2",
          "en": "1–2"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "3–5",
          "uk": "3–5",
          "en": "3–5"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "6–10",
          "uk": "6–10",
          "en": "6–10"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "11–20",
          "uk": "11–20",
          "en": "11–20"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "Более 20",
          "uk": "Понад 20",
          "en": "More than 20"
        }
      }
    ]
  },
  {
    "id": "q10",
    "section": 1,
    "kind": "single",
    "label": {
      "ru": "Насколько вы удовлетворены текущими способами поиска клиентов?",
      "uk": "Наскільки ви задоволені поточними способами пошуку клієнтів?",
      "en": "How satisfied are you with your current ways of finding clients?"
    },
    "required": true,
    "other": false,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "1 — совершенно не удовлетворён(-а)",
          "uk": "1 — зовсім не задоволений(-а)",
          "en": "1 — very dissatisfied"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "2 — скорее не удовлетворён(-а)",
          "uk": "2 — радше не задоволений(-а)",
          "en": "2 — somewhat dissatisfied"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "3 — нейтрально",
          "uk": "3 — нейтрально",
          "en": "3 — neutral"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "4 — скорее удовлетворён(-а)",
          "uk": "4 — радше задоволений(-а)",
          "en": "4 — somewhat satisfied"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "5 — полностью удовлетворён(-а)",
          "uk": "5 — повністю задоволений(-а)",
          "en": "5 — very satisfied"
        }
      }
    ]
  },
  {
    "id": "q11",
    "section": 1,
    "kind": "multi",
    "label": {
      "ru": "С какими сложностями вы сталкиваетесь при поиске клиентов?",
      "uk": "З якими труднощами ви стикаєтеся під час пошуку клієнтів?",
      "en": "What challenges do you face when looking for clients?"
    },
    "required": true,
    "other": true,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Поиск занимает много времени",
          "uk": "Пошук займає багато часу",
          "en": "The search takes too much time"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "Бизнесы редко отвечают на сообщения",
          "uk": "Бізнеси рідко відповідають на повідомлення",
          "en": "Businesses rarely reply to messages"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "Сложно найти заинтересованные в UGC бренды",
          "uk": "Складно знайти бренди, зацікавлені в UGC",
          "en": "Hard to find brands interested in UGC"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "Высокая конкуренция среди креаторов",
          "uk": "Висока конкуренція серед креаторів",
          "en": "High competition among creators"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "Недостаточный охват публикаций в социальных сетях",
          "uk": "Недостатнє охоплення публікацій у соціальних мережах",
          "en": "Low reach of social media posts"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "Сложно найти клиентов в своей локации",
          "uk": "Складно знайти клієнтів у своїй локації",
          "en": "Hard to find local clients"
        }
      },
      {
        "id": "o7",
        "label": {
          "ru": "Низкие бюджеты заказчиков",
          "uk": "Низькі бюджети замовників",
          "en": "Low client budgets"
        }
      },
      {
        "id": "o8",
        "label": {
          "ru": "Сложно найти зарубежных клиентов",
          "uk": "Складно знайти закордонних клієнтів",
          "en": "Hard to find international clients"
        }
      },
      {
        "id": "o9",
        "label": {
          "ru": "Нестабильное количество заказов",
          "uk": "Нестабільна кількість замовлень",
          "en": "Inconsistent number of orders"
        }
      },
      {
        "id": "o10",
        "label": {
          "ru": "Не испытываю существенных сложностей",
          "uk": "Не маю суттєвих труднощів",
          "en": "No significant challenges"
        }
      }
    ],
    "exclusive": "o10"
  },
  {
    "id": "q12",
    "section": 2,
    "kind": "multi",
    "label": {
      "ru": "Где вы размещаете своё портфолио?",
      "uk": "Де ви розміщуєте своє портфоліо?",
      "en": "Where do you host or share your portfolio?"
    },
    "required": true,
    "other": true,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Instagram",
          "uk": "Instagram",
          "en": "Instagram"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "TikTok",
          "uk": "TikTok",
          "en": "TikTok"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "Canva",
          "uk": "Canva",
          "en": "Canva"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "Notion",
          "uk": "Notion",
          "en": "Notion"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "Google Drive",
          "uk": "Google Drive",
          "en": "Google Drive"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "Персональный сайт",
          "uk": "Власний сайт",
          "en": "Personal website"
        }
      },
      {
        "id": "o7",
        "label": {
          "ru": "Специализированные платформы",
          "uk": "Спеціалізовані платформи",
          "en": "Dedicated platforms"
        }
      },
      {
        "id": "o8",
        "label": {
          "ru": "Отправляю примеры работ напрямую клиентам",
          "uk": "Надсилаю приклади робіт безпосередньо клієнтам",
          "en": "I send examples directly to clients"
        }
      },
      {
        "id": "o9",
        "label": {
          "ru": "У меня нет отдельного портфолио",
          "uk": "Не маю окремого портфоліо",
          "en": "I do not have a separate portfolio"
        }
      }
    ],
    "exclusive": "o9"
  },
  {
    "id": "q13",
    "section": 2,
    "kind": "single",
    "label": {
      "ru": "Пользуетесь ли вы специализированными платформами для поиска UGC-заказов?",
      "uk": "Чи користуєтеся ви спеціалізованими платформами для пошуку UGC-замовлень?",
      "en": "Do you use dedicated platforms to find UGC projects?"
    },
    "required": true,
    "other": false,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Да, регулярно",
          "uk": "Так, регулярно",
          "en": "Yes, regularly"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "Да, периодически",
          "uk": "Так, час від часу",
          "en": "Yes, occasionally"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "Пользовался(-ась) раньше, но перестал(-а)",
          "uk": "Користувався(-лася) раніше, але перестав(-ла)",
          "en": "I used to, but stopped"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "Знаю о них, но никогда не пользовался(-ась)",
          "uk": "Знаю про них, але ніколи не користувався(-лася)",
          "en": "I know about them, but have never used them"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "Не знаю таких платформ",
          "uk": "Не знаю таких платформ",
          "en": "I do not know any such platforms"
        }
      }
    ]
  },
  {
    "id": "q14",
    "section": 2,
    "kind": "text",
    "label": {
      "ru": "Какие специализированные UGC-платформы вы знаете или использовали?",
      "uk": "Які спеціалізовані UGC-платформи ви знаєте або використовували?",
      "en": "Which dedicated UGC platforms do you know or have you used?"
    },
    "required": false,
    "other": false
  },
  {
    "id": "q15",
    "section": 2,
    "kind": "multi",
    "label": {
      "ru": "Если вы не пользуетесь специализированными платформами или используете их редко, то почему?",
      "uk": "Якщо ви не користуєтеся спеціалізованими платформами або використовуєте їх рідко, то чому?",
      "en": "If you do not use dedicated platforms, or use them rarely, why?"
    },
    "required": false,
    "other": true,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Сложный или неудобный интерфейс",
          "uk": "Складний або незручний інтерфейс",
          "en": "Complex or inconvenient interface"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "Сложная регистрация",
          "uk": "Складна реєстрація",
          "en": "Complicated sign-up"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "Языковой барьер",
          "uk": "Мовний бар’єр",
          "en": "Language barrier"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "Высокая стоимость подписки",
          "uk": "Висока вартість підписки",
          "en": "High subscription cost"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "Комиссии за сотрудничество",
          "uk": "Комісії за співпрацю",
          "en": "Collaboration fees"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "Недостаточно подходящих предложений",
          "uk": "Недостатньо відповідних пропозицій",
          "en": "Not enough suitable opportunities"
        }
      },
      {
        "id": "o7",
        "label": {
          "ru": "Платформы недоступны в моей стране",
          "uk": "Платформи недоступні в моїй країні",
          "en": "Unavailable in my country"
        }
      },
      {
        "id": "o8",
        "label": {
          "ru": "Не уверен(-а) в их эффективности",
          "uk": "Не впевнений(-а) в їхній ефективності",
          "en": "Unsure how effective they are"
        }
      },
      {
        "id": "o9",
        "label": {
          "ru": "Мне удобнее пользоваться социальными сетями",
          "uk": "Мені зручніше користуватися соціальними мережами",
          "en": "Social media is more convenient for me"
        }
      },
      {
        "id": "o10",
        "label": {
          "ru": "Не знаю подходящих платформ",
          "uk": "Не знаю відповідних платформ",
          "en": "I do not know suitable platforms"
        }
      },
      {
        "id": "o11",
        "label": {
          "ru": "Регулярно пользуюсь, меня всё устраивает",
          "uk": "Регулярно користуюся, мене все влаштовує",
          "en": "I use them regularly and am happy with them"
        }
      }
    ],
    "exclusive": "o11"
  },
  {
    "id": "q16",
    "section": 3,
    "kind": "single",
    "label": {
      "ru": "Сколько денег вы сейчас тратите ежемесячно на продвижение своих услуг и поиск клиентов?",
      "uk": "Скільки грошей ви зараз витрачаєте щомісяця на просування своїх послуг і пошук клієнтів?",
      "en": "How much do you currently spend each month promoting your services and finding clients?"
    },
    "required": true,
    "other": false,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Не трачу деньги",
          "uk": "Не витрачаю гроші",
          "en": "Nothing"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "До $5",
          "uk": "До $5",
          "en": "Under $5"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "$5–10",
          "uk": "$5–10",
          "en": "$5–10"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "$11–20",
          "uk": "$11–20",
          "en": "$11–20"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "$21–50",
          "uk": "$21–50",
          "en": "$21–50"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "$51–100",
          "uk": "$51–100",
          "en": "$51–100"
        }
      },
      {
        "id": "o7",
        "label": {
          "ru": "Более $100",
          "uk": "Понад $100",
          "en": "More than $100"
        }
      }
    ]
  },
  {
    "id": "q17",
    "section": 3,
    "kind": "single",
    "label": {
      "ru": "Какой ежемесячный бюджет вы готовы выделять на инструменты продвижения своих услуг и поиска новых клиентов?",
      "uk": "Який щомісячний бюджет ви готові виділяти на інструменти просування своїх послуг і пошуку нових клієнтів?",
      "en": "What monthly budget would you be willing to spend on tools to promote your services and find new clients?"
    },
    "required": true,
    "other": false,
    "options": [
      {
        "id": "o1",
        "label": {
          "ru": "Не готов(-а) платить",
          "uk": "Не готовий(-а) платити",
          "en": "Not willing to pay"
        }
      },
      {
        "id": "o2",
        "label": {
          "ru": "Менее $3",
          "uk": "Менше $3",
          "en": "Less than $3"
        }
      },
      {
        "id": "o3",
        "label": {
          "ru": "$3–5",
          "uk": "$3–5",
          "en": "$3–5"
        }
      },
      {
        "id": "o4",
        "label": {
          "ru": "$6–10",
          "uk": "$6–10",
          "en": "$6–10"
        }
      },
      {
        "id": "o5",
        "label": {
          "ru": "$11–20",
          "uk": "$11–20",
          "en": "$11–20"
        }
      },
      {
        "id": "o6",
        "label": {
          "ru": "$21–50",
          "uk": "$21–50",
          "en": "$21–50"
        }
      },
      {
        "id": "o7",
        "label": {
          "ru": "Более $50",
          "uk": "Понад $50",
          "en": "More than $50"
        }
      },
      {
        "id": "o8",
        "label": {
          "ru": "Зависит от эффективности инструментов",
          "uk": "Залежить від ефективності інструментів",
          "en": "Depends on how effective the tools are"
        }
      },
      {
        "id": "o9",
        "label": {
          "ru": "Пока не могу определиться",
          "uk": "Поки не можу визначитися",
          "en": "Not sure yet"
        }
      }
    ]
  },
  {
    "id": "q18",
    "section": 3,
    "kind": "paragraph",
    "label": {
      "ru": "Что бы вы хотели изменить в существующих способах поиска клиентов и продвижения своих услуг?",
      "uk": "Що б ви хотіли змінити в наявних способах пошуку клієнтів і просування своїх послуг?",
      "en": "What would you change about existing ways of finding clients and promoting your services?"
    },
    "required": false,
    "other": false
  }
];
