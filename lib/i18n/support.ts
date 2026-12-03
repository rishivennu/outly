/** Client-safe UI strings for the chat widget and help centre. Add a language by adding a key to LANGS, T and HELP_T. */
export type Lang = "en" | "hi" | "es" | "fr" | "de" | "pt" | "ar" | "zh" | "ja" | "ru" | "id" | "bn";
export const LANGS: { id: Lang; label: string; short: string; dir?: "rtl" }[] = [
  { id: "en", label: "English", short: "EN" },
  { id: "hi", label: "हिन्दी", short: "हि" },
  { id: "es", label: "Español", short: "ES" },
  { id: "fr", label: "Français", short: "FR" },
  { id: "de", label: "Deutsch", short: "DE" },
  { id: "pt", label: "Português", short: "PT" },
  { id: "ar", label: "العربية", short: "ع", dir: "rtl" },
  { id: "zh", label: "中文", short: "中" },
  { id: "ja", label: "日本語", short: "日" },
  { id: "ru", label: "Русский", short: "RU" },
  { id: "id", label: "Bahasa Indonesia", short: "ID" },
  { id: "bn", label: "বাংলা", short: "বা" },
];
export const LANG_IDS = LANGS.map((l) => l.id) as [Lang, ...Lang[]];
export const LANG_KEY = "outly-lang";
export const isLang = (v: unknown): v is Lang => typeof v === "string" && (LANG_IDS as string[]).includes(v);
export const langDir = (l: Lang) => (LANGS.find((x) => x.id === l)?.dir ?? "ltr") as "ltr" | "rtl";

type ChatT = {
  open: string; close: string; title: string; status: string; hello: string; placeholder: string; send: string; thinking: string;
  helpful: string; yes: string; no: string; human: string; escalate: string; email: string; raise: string; raising: string;
  raised: (ref: string, emailed: boolean) => string; duplicate: (ref: string) => string; glad: string; offline: string; error: string;
  suggestions: string[]; related: string; faqLink: string; lang: string; more: string; nudge: string;
};

export const T: Record<Lang, ChatT> = {
  en: {
    open: "Chat with Pip", close: "Close chat", title: "Pip from Outlly", status: "Online",
    hello: "Hi! I'm Pip. Ask me anything about Outlly: billing, publishing, your account. If I can't solve it, I'll get a person.",
    placeholder: "Type your question", send: "Send", thinking: "Pip is thinking",
    helpful: "Did that help?", yes: "Yes, thanks", no: "Not really", human: "Talk to a person",
    escalate: "Where should our support team reply?",
    email: "Your email", raise: "Send to support team", raising: "Sending to support team",
    raised: (ref, emailed) => `Done. Ticket ${ref} is open${emailed ? " and we've emailed you a copy" : ""}. A person will reply soon, usually within a few hours.`,
    duplicate: (ref) => `You already have ticket ${ref} open about this, so I added this chat to it.`,
    glad: "Glad I could help! Anything else?",
    offline: "You're offline. I'll be here when you reconnect.",
    error: "Something got in the way. Try again in a moment.",
    suggestions: ["How do I cancel my plan?", "Where are my invoices?", "My payment failed", "Why did my post fail?"],
    related: "Related", faqLink: "All help questions", lang: "Language",
    more: "Sorry about that. Can you tell me a bit more?", nudge: "Questions? I can help.",
  },
  hi: {
    open: "Pip से बात करें", close: "चैट बंद करें", title: "Outlly का Pip", status: "ऑनलाइन",
    hello: "नमस्ते! मैं Pip हूँ। Outlly के बारे में कुछ भी पूछिए: बिलिंग, पब्लिशिंग, आपका अकाउंट। अगर मैं हल न कर पाऊँ, तो किसी व्यक्ति को बुला दूँगा।",
    placeholder: "अपना सवाल लिखें", send: "भेजें", thinking: "Pip सोच रहा है",
    helpful: "क्या इससे मदद मिली?", yes: "हाँ, धन्यवाद", no: "नहीं", human: "किसी व्यक्ति से बात करें",
    escalate: "हमारी सपोर्ट टीम कहाँ जवाब दे?",
    email: "आपका ईमेल", raise: "सपोर्ट टीम को भेजें", raising: "टिकट खुल रहा है",
    raised: (ref, emailed) => `हो गया। टिकट ${ref} खुल गया है${emailed ? " और इसकी कॉपी आपको ईमेल कर दी गई है" : ""}। जल्द ही कोई व्यक्ति जवाब देगा।`,
    duplicate: (ref) => `इस बारे में आपका टिकट ${ref} पहले से खुला है, मैंने यह चैट उसी में जोड़ दी है।`,
    glad: "खुशी हुई कि मदद कर सका! और कुछ?",
    offline: "आप ऑफ़लाइन हैं। दोबारा कनेक्ट होने पर मैं यहीं मिलूँगा।",
    error: "कुछ गड़बड़ हो गई। थोड़ी देर में फिर कोशिश करें।",
    suggestions: ["मैं अपना प्लान कैसे रद्द करूँ?", "मेरे इनवॉइस कहाँ हैं?", "मेरा पेमेंट फेल हो गया", "मेरी पोस्ट फेल क्यों हुई?"],
    related: "संबंधित", faqLink: "सभी सवाल", lang: "भाषा",
    more: "माफ़ कीजिए। क्या आप थोड़ा और बता सकते हैं?", nudge: "कोई सवाल? मैं मदद कर सकता हूँ।",
  },
  es: {
    open: "Chatea con Pip", close: "Cerrar chat", title: "Pip de Outlly", status: "En línea",
    hello: "¡Hola! Soy Pip. Pregúntame lo que quieras sobre Outlly: facturación, publicaciones o tu cuenta. Si no puedo resolverlo, te paso con una persona.",
    placeholder: "Escribe tu pregunta", send: "Enviar", thinking: "Pip está pensando",
    helpful: "¿Te ayudó?", yes: "Sí, gracias", no: "No mucho", human: "Hablar con una persona",
    escalate: "¿A dónde debe responder nuestro equipo de soporte?",
    email: "Tu correo", raise: "Enviar al equipo de soporte", raising: "Abriendo ticket",
    raised: (ref, emailed) => `Listo. El ticket ${ref} está abierto${emailed ? " y te enviamos una copia por correo" : ""}. Una persona te responderá pronto, normalmente en pocas horas.`,
    duplicate: (ref) => `Ya tienes el ticket ${ref} abierto sobre esto, así que añadí este chat.`,
    glad: "¡Me alegra haber ayudado! ¿Algo más?",
    offline: "Estás sin conexión. Aquí estaré cuando vuelvas.",
    error: "Algo salió mal. Inténtalo de nuevo en un momento.",
    suggestions: ["¿Cómo cancelo mi plan?", "¿Dónde están mis facturas?", "Mi pago falló", "¿Por qué falló mi publicación?"],
    related: "Relacionado", faqLink: "Todas las preguntas", lang: "Idioma",
    more: "Lo siento. ¿Me cuentas un poco más?", nudge: "¿Dudas? Te ayudo.",
  },
  fr: {
    open: "Discuter avec Pip", close: "Fermer le chat", title: "Pip d'Outlly", status: "En ligne",
    hello: "Salut ! Je suis Pip. Pose-moi tes questions sur Outlly : facturation, publication, ton compte. Si je ne peux pas t'aider, je fais appel à une personne.",
    placeholder: "Écris ta question", send: "Envoyer", thinking: "Pip réfléchit",
    helpful: "Ça t'a aidé ?", yes: "Oui, merci", no: "Pas vraiment", human: "Parler à une personne",
    escalate: "Où notre équipe d'assistance doit-elle répondre ?",
    email: "Ton e-mail", raise: "Envoyer à l'assistance", raising: "Ouverture du ticket",
    raised: (ref, emailed) => `C'est fait. Le ticket ${ref} est ouvert${emailed ? " et une copie t'a été envoyée par e-mail" : ""}. Une personne te répondra bientôt, en général sous quelques heures.`,
    duplicate: (ref) => `Tu as déjà le ticket ${ref} ouvert à ce sujet, j'y ai ajouté cette conversation.`,
    glad: "Ravi d'avoir aidé ! Autre chose ?",
    offline: "Tu es hors ligne. Je serai là à ton retour.",
    error: "Un souci est survenu. Réessaie dans un instant.",
    suggestions: ["Comment annuler mon abonnement ?", "Où sont mes factures ?", "Mon paiement a échoué", "Pourquoi ma publication a échoué ?"],
    related: "Voir aussi", faqLink: "Toutes les questions", lang: "Langue",
    more: "Désolé. Tu peux m'en dire un peu plus ?", nudge: "Une question ? Je peux aider.",
  },
  de: {
    open: "Mit Pip chatten", close: "Chat schließen", title: "Pip von Outlly", status: "Online",
    hello: "Hallo! Ich bin Pip. Frag mich alles zu Outlly: Abrechnung, Veröffentlichen, dein Konto. Wenn ich nicht helfen kann, hole ich einen Menschen dazu.",
    placeholder: "Deine Frage", send: "Senden", thinking: "Pip denkt nach",
    helpful: "Hat das geholfen?", yes: "Ja, danke", no: "Nicht wirklich", human: "Mit einem Menschen sprechen",
    escalate: "Wohin soll unser Support-Team antworten?",
    email: "Deine E-Mail", raise: "An den Support senden", raising: "Ticket wird geöffnet",
    raised: (ref, emailed) => `Erledigt. Ticket ${ref} ist offen${emailed ? " und wir haben dir eine Kopie gemailt" : ""}. Ein Mensch antwortet bald, meist innerhalb weniger Stunden.`,
    duplicate: (ref) => `Du hast dazu schon Ticket ${ref} offen, ich habe diesen Chat hinzugefügt.`,
    glad: "Freut mich, dass ich helfen konnte! Noch etwas?",
    offline: "Du bist offline. Ich bin da, sobald du wieder verbunden bist.",
    error: "Da ist etwas schiefgelaufen. Versuch es gleich noch einmal.",
    suggestions: ["Wie kündige ich mein Abo?", "Wo finde ich meine Rechnungen?", "Meine Zahlung ist fehlgeschlagen", "Warum ist mein Post fehlgeschlagen?"],
    related: "Passend dazu", faqLink: "Alle Hilfefragen", lang: "Sprache",
    more: "Das tut mir leid. Kannst du mir etwas mehr erzählen?", nudge: "Fragen? Ich helfe gern.",
  },
  pt: {
    open: "Conversar com o Pip", close: "Fechar chat", title: "Pip da Outlly", status: "Online",
    hello: "Oi! Eu sou o Pip. Pergunte o que quiser sobre a Outlly: cobrança, publicação, sua conta. Se eu não resolver, chamo uma pessoa.",
    placeholder: "Digite sua pergunta", send: "Enviar", thinking: "Pip está pensando",
    helpful: "Ajudou?", yes: "Sim, obrigado", no: "Não muito", human: "Falar com uma pessoa",
    escalate: "Para onde nossa equipe de suporte deve responder?",
    email: "Seu e-mail", raise: "Enviar para o suporte", raising: "Abrindo chamado",
    raised: (ref, emailed) => `Pronto. O chamado ${ref} está aberto${emailed ? " e enviamos uma cópia por e-mail" : ""}. Uma pessoa vai responder em breve, normalmente em poucas horas.`,
    duplicate: (ref) => `Você já tem o chamado ${ref} aberto sobre isso, então adicionei esta conversa a ele.`,
    glad: "Que bom que ajudei! Mais alguma coisa?",
    offline: "Você está offline. Estarei aqui quando voltar.",
    error: "Algo deu errado. Tente de novo em instantes.",
    suggestions: ["Como cancelo meu plano?", "Onde estão minhas faturas?", "Meu pagamento falhou", "Por que minha publicação falhou?"],
    related: "Relacionado", faqLink: "Todas as perguntas", lang: "Idioma",
    more: "Desculpe. Pode me contar um pouco mais?", nudge: "Dúvidas? Eu ajudo.",
  },
  ar: {
    open: "تحدث مع Pip", close: "إغلاق المحادثة", title: "Pip من Outlly", status: "متصل",
    hello: "مرحبًا! أنا Pip. اسألني أي شيء عن Outlly: الفواتير، النشر، حسابك. إذا لم أستطع الحل، سأحوّلك إلى شخص من فريقنا.",
    placeholder: "اكتب سؤالك", send: "إرسال", thinking: "Pip يفكر",
    helpful: "هل ساعدك ذلك؟", yes: "نعم، شكرًا", no: "ليس تمامًا", human: "التحدث مع شخص",
    escalate: "إلى أين يرد فريق الدعم؟",
    email: "بريدك الإلكتروني", raise: "إرسال إلى فريق الدعم", raising: "جارٍ فتح التذكرة",
    raised: (ref, emailed) => `تم. التذكرة ${ref} مفتوحة${emailed ? " وأرسلنا لك نسخة بالبريد" : ""}. سيرد عليك شخص قريبًا، عادةً خلال ساعات قليلة.`,
    duplicate: (ref) => `لديك بالفعل التذكرة ${ref} مفتوحة بخصوص هذا، فأضفت هذه المحادثة إليها.`,
    glad: "سعيد أنني ساعدت! هل من شيء آخر؟",
    offline: "أنت غير متصل. سأكون هنا عند عودتك.",
    error: "حدث خطأ ما. حاول مرة أخرى بعد قليل.",
    suggestions: ["كيف ألغي اشتراكي؟", "أين فواتيري؟", "فشل الدفع", "لماذا فشل منشوري؟"],
    related: "ذو صلة", faqLink: "كل أسئلة المساعدة", lang: "اللغة",
    more: "آسف لذلك. هل يمكنك إخباري بالمزيد؟", nudge: "لديك سؤال؟ يمكنني المساعدة.",
  },
  zh: {
    open: "和 Pip 聊天", close: "关闭聊天", title: "Outlly 的 Pip", status: "在线",
    hello: "你好！我是 Pip。关于 Outlly 的任何问题都可以问我：账单、发布、你的账户。如果我解决不了，我会请同事来帮你。",
    placeholder: "输入你的问题", send: "发送", thinking: "Pip 正在思考",
    helpful: "有帮助吗？", yes: "有，谢谢", no: "不太有", human: "联系人工客服",
    escalate: "支持团队应该回复到哪里？",
    email: "你的邮箱", raise: "发送给支持团队", raising: "正在提交工单",
    raised: (ref, emailed) => `好了。工单 ${ref} 已创建${emailed ? "，副本已发送到你的邮箱" : ""}。工作人员很快会回复，通常在几小时内。`,
    duplicate: (ref) => `你已经有关于此问题的工单 ${ref}，我把这段对话加进去了。`,
    glad: "很高兴能帮上忙！还有别的吗？",
    offline: "你已离线。重新连接后我还在这里。",
    error: "出了点问题，请稍后再试。",
    suggestions: ["如何取消我的套餐？", "我的发票在哪里？", "我的付款失败了", "为什么我的帖子发布失败？"],
    related: "相关", faqLink: "全部帮助问题", lang: "语言",
    more: "抱歉。能再多说一点吗？", nudge: "有问题？我可以帮忙。",
  },
  ja: {
    open: "Pip とチャット", close: "チャットを閉じる", title: "Outlly の Pip", status: "オンライン",
    hello: "こんにちは！Pip です。Outlly のことなら何でも聞いてください。請求、投稿、アカウントなど。解決できないときは担当者につなぎます。",
    placeholder: "質問を入力", send: "送信", thinking: "Pip が考え中",
    helpful: "お役に立てましたか？", yes: "はい、ありがとう", no: "いまひとつ", human: "担当者と話す",
    escalate: "サポートチームの返信先を教えてください。",
    email: "メールアドレス", raise: "サポートチームに送る", raising: "チケットを作成中",
    raised: (ref, emailed) => `完了しました。チケット ${ref} を作成しました${emailed ? "。控えをメールでお送りしました" : ""}。通常は数時間以内に担当者が返信します。`,
    duplicate: (ref) => `この件ではすでにチケット ${ref} があるので、このチャットを追加しました。`,
    glad: "お役に立ててうれしいです！ほかに何かありますか？",
    offline: "オフラインです。再接続したらまたお手伝いします。",
    error: "問題が発生しました。少し待ってからもう一度お試しください。",
    suggestions: ["プランを解約するには？", "請求書はどこ？", "支払いに失敗しました", "投稿が失敗したのはなぜ？"],
    related: "関連", faqLink: "ヘルプの質問一覧", lang: "言語",
    more: "すみません。もう少し詳しく教えてもらえますか？", nudge: "質問はありますか？お手伝いします。",
  },
  ru: {
    open: "Чат с Pip", close: "Закрыть чат", title: "Pip из Outlly", status: "В сети",
    hello: "Привет! Я Pip. Спрашивайте что угодно об Outlly: оплата, публикации, ваш аккаунт. Если не смогу помочь, позову человека.",
    placeholder: "Введите вопрос", send: "Отправить", thinking: "Pip думает",
    helpful: "Это помогло?", yes: "Да, спасибо", no: "Не совсем", human: "Связаться с человеком",
    escalate: "Куда службе поддержки отправить ответ?",
    email: "Ваш email", raise: "Отправить в поддержку", raising: "Создаём обращение",
    raised: (ref, emailed) => `Готово. Обращение ${ref} создано${emailed ? ", копия отправлена вам на почту" : ""}. Специалист скоро ответит, обычно в течение нескольких часов.`,
    duplicate: (ref) => `У вас уже есть обращение ${ref} по этому вопросу, я добавил к нему этот чат.`,
    glad: "Рад, что помог! Что-нибудь ещё?",
    offline: "Вы офлайн. Я буду здесь, когда связь вернётся.",
    error: "Что-то пошло не так. Попробуйте чуть позже.",
    suggestions: ["Как отменить подписку?", "Где мои счета?", "Оплата не прошла", "Почему публикация не удалась?"],
    related: "Похожее", faqLink: "Все вопросы", lang: "Язык",
    more: "Извините. Расскажете чуть подробнее?", nudge: "Есть вопросы? Я помогу.",
  },
  id: {
    open: "Chat dengan Pip", close: "Tutup chat", title: "Pip dari Outlly", status: "Online",
    hello: "Hai! Aku Pip. Tanya apa saja tentang Outlly: tagihan, publikasi, akunmu. Kalau aku tidak bisa membantu, aku panggilkan orang dari tim kami.",
    placeholder: "Ketik pertanyaanmu", send: "Kirim", thinking: "Pip sedang berpikir",
    helpful: "Apakah ini membantu?", yes: "Ya, terima kasih", no: "Kurang", human: "Bicara dengan orang",
    escalate: "Ke mana tim support harus membalas?",
    email: "Email kamu", raise: "Kirim ke tim support", raising: "Membuka tiket",
    raised: (ref, emailed) => `Selesai. Tiket ${ref} sudah dibuka${emailed ? " dan salinannya sudah kami kirim ke email kamu" : ""}. Tim kami akan segera membalas, biasanya dalam beberapa jam.`,
    duplicate: (ref) => `Kamu sudah punya tiket ${ref} untuk hal ini, jadi chat ini aku tambahkan ke sana.`,
    glad: "Senang bisa membantu! Ada lagi?",
    offline: "Kamu sedang offline. Aku akan tetap di sini saat kamu terhubung lagi.",
    error: "Ada kendala. Coba lagi sebentar lagi.",
    suggestions: ["Bagaimana cara membatalkan paket?", "Di mana invoice saya?", "Pembayaran saya gagal", "Kenapa postingan saya gagal?"],
    related: "Terkait", faqLink: "Semua pertanyaan", lang: "Bahasa",
    more: "Maaf soal itu. Bisa ceritakan sedikit lagi?", nudge: "Ada pertanyaan? Aku bisa bantu.",
  },
  bn: {
    open: "Pip-এর সাথে চ্যাট", close: "চ্যাট বন্ধ করুন", title: "Outlly-এর Pip", status: "অনলাইন",
    hello: "নমস্কার! আমি Pip। Outlly নিয়ে যা খুশি জিজ্ঞেস করুন: বিলিং, পাবলিশিং, আপনার অ্যাকাউন্ট। আমি সমাধান না পারলে একজন মানুষকে ডেকে দেব।",
    placeholder: "আপনার প্রশ্ন লিখুন", send: "পাঠান", thinking: "Pip ভাবছে",
    helpful: "এটা কি কাজে লাগল?", yes: "হ্যাঁ, ধন্যবাদ", no: "তেমন না", human: "একজন মানুষের সাথে কথা বলুন",
    escalate: "আমাদের সাপোর্ট টিম কোথায় উত্তর দেবে?",
    email: "আপনার ইমেল", raise: "সাপোর্ট টিমকে পাঠান", raising: "টিকিট খোলা হচ্ছে",
    raised: (ref, emailed) => `হয়ে গেছে। টিকিট ${ref} খোলা হয়েছে${emailed ? " এবং একটি কপি আপনার ইমেলে পাঠানো হয়েছে" : ""}। শিগগিরই কেউ উত্তর দেবে, সাধারণত কয়েক ঘণ্টার মধ্যে।`,
    duplicate: (ref) => `এ বিষয়ে আপনার টিকিট ${ref} আগেই খোলা আছে, তাই এই চ্যাটটি তাতে যোগ করেছি।`,
    glad: "সাহায্য করতে পেরে ভালো লাগল! আর কিছু?",
    offline: "আপনি অফলাইনে আছেন। আবার যুক্ত হলে আমি এখানেই থাকব।",
    error: "কিছু একটা সমস্যা হয়েছে। একটু পরে আবার চেষ্টা করুন।",
    suggestions: ["আমার প্ল্যান কীভাবে বাতিল করব?", "আমার ইনভয়েস কোথায়?", "আমার পেমেন্ট ব্যর্থ হয়েছে", "আমার পোস্ট কেন ব্যর্থ হল?"],
    related: "সম্পর্কিত", faqLink: "সব প্রশ্ন", lang: "ভাষা",
    more: "দুঃখিত। আরেকটু বিস্তারিত বলবেন?", nudge: "প্রশ্ন আছে? আমি সাহায্য করতে পারি।",
  },
};

type HelpT = { eyebrow: string; title: string; search: string; noMatch: string; all: string; stuck: string; stuckBody: string; ask: string; write: string; name: string; email: string; message: string; submit: string; sent: (r: string) => string };
export const HELP_T: Record<Lang, HelpT> = {
  en: { eyebrow: "Help centre", title: "How can we help?", search: "Search questions", noMatch: "No questions match that yet.", all: "All", stuck: "Still stuck?", stuckBody: "Ask Pip, or write to us and a person will reply by email.", ask: "Ask Pip", write: "Write to us", name: "Name", email: "Email", message: "What's going on?", submit: "Send to support", sent: (r) => `Thanks. Ticket ${r} is open and a copy is in your inbox.` },
  hi: { eyebrow: "हेल्प सेंटर", title: "हम कैसे मदद करें?", search: "सवाल खोजें", noMatch: "इससे मिलता कोई सवाल अभी नहीं है।", all: "सभी", stuck: "अब भी अटके हैं?", stuckBody: "Pip से पूछें, या हमें लिखें, कोई व्यक्ति ईमेल से जवाब देगा।", ask: "Pip से पूछें", write: "हमें लिखें", name: "नाम", email: "ईमेल", message: "क्या समस्या है?", submit: "सपोर्ट को भेजें", sent: (r) => `धन्यवाद। टिकट ${r} खुल गया है और कॉपी आपके ईमेल पर है।` },
  es: { eyebrow: "Centro de ayuda", title: "¿Cómo podemos ayudarte?", search: "Buscar preguntas", noMatch: "Aún no hay preguntas que coincidan.", all: "Todas", stuck: "¿Sigues atascado?", stuckBody: "Pregúntale a Pip o escríbenos y una persona te responderá por correo.", ask: "Preguntar a Pip", write: "Escríbenos", name: "Nombre", email: "Correo", message: "¿Qué está pasando?", submit: "Enviar a soporte", sent: (r) => `Gracias. El ticket ${r} está abierto y tienes una copia en tu correo.` },
  fr: { eyebrow: "Centre d'aide", title: "Comment pouvons-nous aider ?", search: "Rechercher une question", noMatch: "Aucune question ne correspond pour l'instant.", all: "Toutes", stuck: "Toujours bloqué ?", stuckBody: "Demande à Pip, ou écris-nous et une personne te répondra par e-mail.", ask: "Demander à Pip", write: "Nous écrire", name: "Nom", email: "E-mail", message: "Que se passe-t-il ?", submit: "Envoyer au support", sent: (r) => `Merci. Le ticket ${r} est ouvert et une copie est dans ta boîte mail.` },
  de: { eyebrow: "Hilfe-Center", title: "Wie können wir helfen?", search: "Fragen durchsuchen", noMatch: "Dazu passt noch keine Frage.", all: "Alle", stuck: "Kommst du nicht weiter?", stuckBody: "Frag Pip oder schreib uns, ein Mensch antwortet per E-Mail.", ask: "Pip fragen", write: "Schreib uns", name: "Name", email: "E-Mail", message: "Was ist los?", submit: "An den Support senden", sent: (r) => `Danke. Ticket ${r} ist offen, eine Kopie liegt in deinem Postfach.` },
  pt: { eyebrow: "Central de ajuda", title: "Como podemos ajudar?", search: "Buscar perguntas", noMatch: "Nenhuma pergunta corresponde ainda.", all: "Todas", stuck: "Ainda com dúvida?", stuckBody: "Pergunte ao Pip ou escreva para nós e uma pessoa responde por e-mail.", ask: "Perguntar ao Pip", write: "Fale conosco", name: "Nome", email: "E-mail", message: "O que está acontecendo?", submit: "Enviar ao suporte", sent: (r) => `Obrigado. O chamado ${r} está aberto e uma cópia está no seu e-mail.` },
  ar: { eyebrow: "مركز المساعدة", title: "كيف يمكننا المساعدة؟", search: "ابحث في الأسئلة", noMatch: "لا توجد أسئلة مطابقة بعد.", all: "الكل", stuck: "ما زلت عالقًا؟", stuckBody: "اسأل Pip، أو راسلنا وسيرد عليك شخص عبر البريد.", ask: "اسأل Pip", write: "راسلنا", name: "الاسم", email: "البريد الإلكتروني", message: "ما المشكلة؟", submit: "إرسال إلى الدعم", sent: (r) => `شكرًا. التذكرة ${r} مفتوحة ونسخة منها في بريدك.` },
  zh: { eyebrow: "帮助中心", title: "需要什么帮助？", search: "搜索问题", noMatch: "暂时没有匹配的问题。", all: "全部", stuck: "还没解决？", stuckBody: "问问 Pip，或给我们留言，工作人员会通过邮件回复。", ask: "问 Pip", write: "给我们留言", name: "姓名", email: "邮箱", message: "遇到了什么问题？", submit: "发送给客服", sent: (r) => `谢谢。工单 ${r} 已创建，副本已发送到你的邮箱。` },
  ja: { eyebrow: "ヘルプセンター", title: "どのようなご用件ですか？", search: "質問を検索", noMatch: "一致する質問はまだありません。", all: "すべて", stuck: "まだ解決しませんか？", stuckBody: "Pip に聞くか、お問い合わせいただければ担当者がメールで返信します。", ask: "Pip に聞く", write: "お問い合わせ", name: "お名前", email: "メール", message: "どうされましたか？", submit: "サポートに送信", sent: (r) => `ありがとうございます。チケット ${r} を作成し、控えをメールでお送りしました。` },
  ru: { eyebrow: "Центр помощи", title: "Чем помочь?", search: "Поиск по вопросам", noMatch: "Пока нет подходящих вопросов.", all: "Все", stuck: "Всё ещё нужна помощь?", stuckBody: "Спросите Pip или напишите нам, и человек ответит по почте.", ask: "Спросить Pip", write: "Написать нам", name: "Имя", email: "Email", message: "Что случилось?", submit: "Отправить в поддержку", sent: (r) => `Спасибо. Обращение ${r} создано, копия у вас на почте.` },
  id: { eyebrow: "Pusat bantuan", title: "Ada yang bisa kami bantu?", search: "Cari pertanyaan", noMatch: "Belum ada pertanyaan yang cocok.", all: "Semua", stuck: "Masih bingung?", stuckBody: "Tanya Pip, atau tulis ke kami dan tim kami akan membalas lewat email.", ask: "Tanya Pip", write: "Tulis ke kami", name: "Nama", email: "Email", message: "Ada masalah apa?", submit: "Kirim ke dukungan", sent: (r) => `Terima kasih. Tiket ${r} sudah dibuka dan salinannya ada di inbox kamu.` },
  bn: { eyebrow: "হেল্প সেন্টার", title: "কীভাবে সাহায্য করতে পারি?", search: "প্রশ্ন খুঁজুন", noMatch: "এখনও মিলে যাওয়া কোনো প্রশ্ন নেই।", all: "সব", stuck: "এখনও আটকে আছেন?", stuckBody: "Pip-কে জিজ্ঞেস করুন, অথবা আমাদের লিখুন, একজন মানুষ ইমেলে উত্তর দেবে।", ask: "Pip-কে জিজ্ঞেস করুন", write: "আমাদের লিখুন", name: "নাম", email: "ইমেল", message: "কী সমস্যা হচ্ছে?", submit: "সাপোর্টে পাঠান", sent: (r) => `ধন্যবাদ। টিকিট ${r} খোলা হয়েছে এবং একটি কপি আপনার ইনবক্সে আছে।` },
};

/** Saved choice first, then the browser's own languages, then English. */
export function readLang(): Lang {
  if (typeof window === "undefined") return "en";
  const v = localStorage.getItem(LANG_KEY);
  if (isLang(v)) return v;
  for (const l of navigator.languages ?? [navigator.language]) {
    const base = l?.toLowerCase().split("-")[0];
    if (isLang(base)) return base;
  }
  return "en";
}
export function writeLang(l: Lang) {
  localStorage.setItem(LANG_KEY, l);
  window.dispatchEvent(new CustomEvent("outly:lang", { detail: l }));
}

/** Pip chat redesign (10-15): labels for the new controls, the screen-reader cues and the account cards. */
export interface ChatX {
  saidYou: string; saidPip: string; newChat: string; newChatDone: string; copy: string; copied: string; jump: string;
  welcome: string; popular: string; charsLeft: (n: number) => string; hint: string; expand: string; shrink: string;
  attention: string; failed: (platform: string, title: string) => string; reconnect: (platform: string) => string;
  expiring: (platform: string, days: number) => string; retry: string; retrying: string; retried: (platform: string) => string;
  retryFailed: string; reconnectBtn: string; seeAll: string; conversation: string; dismiss: string;
}

export const CX: Record<Lang, ChatX> = {
  en: { saidYou: "You said", saidPip: "Pip said", newChat: "New chat", newChatDone: "New chat started", copy: "Copy answer", copied: "Copied", jump: "Jump to the latest message", welcome: "Hi, I'm Pip", popular: "Popular questions", charsLeft: (n) => `${n} characters left`, hint: "Enter to send. Shift and Enter for a new line.", expand: "Make the chat larger", shrink: "Make the chat smaller", attention: "Needs your attention", failed: (p, t) => `"${t}" didn't go to ${p}.`, reconnect: (p) => `${p} needs you to sign in again.`, expiring: (p, d) => `Your ${p} connection ends in ${d} ${d === 1 ? "day" : "days"}.`, retry: "Retry", retrying: "Retrying", retried: (p) => `Sent to ${p} again. I'll keep an eye on it.`, retryFailed: "That retry didn't go through. Try again from Content.", reconnectBtn: "Reconnect", seeAll: "See in Content", conversation: "Conversation with Pip", dismiss: "Dismiss" },
  hi: { saidYou: "आपने कहा", saidPip: "Pip ने कहा", newChat: "नई चैट", newChatDone: "नई चैट शुरू हुई", copy: "जवाब कॉपी करें", copied: "कॉपी हो गया", jump: "सबसे नए संदेश पर जाएं", welcome: "नमस्ते, मैं Pip हूं", popular: "लोकप्रिय सवाल", charsLeft: (n) => `${n} अक्षर बाकी`, hint: "भेजने के लिए Enter. नई लाइन के लिए Shift और Enter.", expand: "चैट बड़ी करें", shrink: "चैट छोटी करें", attention: "आपका ध्यान चाहिए", failed: (p, t) => `"${t}" ${p} पर नहीं गया।`, reconnect: (p) => `${p} में फिर से साइन इन करना होगा।`, expiring: (p, d) => `आपका ${p} कनेक्शन ${d} दिन में खत्म होगा।`, retry: "फिर कोशिश करें", retrying: "कोशिश जारी है", retried: (p) => `${p} पर फिर भेज दिया। मैं नज़र रखूंगा।`, retryFailed: "दोबारा कोशिश नहीं हो पाई। Content से फिर कोशिश करें।", reconnectBtn: "फिर से जोड़ें", seeAll: "Content में देखें", conversation: "Pip के साथ बातचीत", dismiss: "बंद करें" },
  es: { saidYou: "Tú dijiste", saidPip: "Pip dijo", newChat: "Nuevo chat", newChatDone: "Nuevo chat iniciado", copy: "Copiar respuesta", copied: "Copiado", jump: "Ir al último mensaje", welcome: "Hola, soy Pip", popular: "Preguntas frecuentes", charsLeft: (n) => `Quedan ${n} caracteres`, hint: "Enter para enviar. Shift y Enter para una línea nueva.", expand: "Agrandar el chat", shrink: "Achicar el chat", attention: "Necesita tu atención", failed: (p, t) => `"${t}" no se publicó en ${p}.`, reconnect: (p) => `${p} necesita que vuelvas a iniciar sesión.`, expiring: (p, d) => `Tu conexión con ${p} termina en ${d} ${d === 1 ? "día" : "días"}.`, retry: "Reintentar", retrying: "Reintentando", retried: (p) => `Enviado de nuevo a ${p}. Lo vigilaré.`, retryFailed: "Ese reintento no funcionó. Inténtalo desde Contenido.", reconnectBtn: "Reconectar", seeAll: "Ver en Contenido", conversation: "Conversación con Pip", dismiss: "Cerrar" },
  fr: { saidYou: "Tu as dit", saidPip: "Pip a dit", newChat: "Nouvelle conversation", newChatDone: "Nouvelle conversation commencée", copy: "Copier la réponse", copied: "Copié", jump: "Aller au dernier message", welcome: "Salut, je suis Pip", popular: "Questions fréquentes", charsLeft: (n) => `${n} caractères restants`, hint: "Entrée pour envoyer. Maj et Entrée pour une nouvelle ligne.", expand: "Agrandir la fenêtre", shrink: "Réduire la fenêtre", attention: "À traiter", failed: (p, t) => `« ${t} » n'a pas été publié sur ${p}.`, reconnect: (p) => `${p} te demande de te reconnecter.`, expiring: (p, d) => `Ta connexion ${p} expire dans ${d} jour${d === 1 ? "" : "s"}.`, retry: "Réessayer", retrying: "Nouvel essai", retried: (p) => `Renvoyé sur ${p}. Je garde un œil dessus.`, retryFailed: "Ce nouvel essai n'a pas marché. Réessaie depuis Contenu.", reconnectBtn: "Reconnecter", seeAll: "Voir dans Contenu", conversation: "Conversation avec Pip", dismiss: "Fermer" },
  de: { saidYou: "Du hast gesagt", saidPip: "Pip hat gesagt", newChat: "Neuer Chat", newChatDone: "Neuer Chat gestartet", copy: "Antwort kopieren", copied: "Kopiert", jump: "Zur neuesten Nachricht", welcome: "Hi, ich bin Pip", popular: "Häufige Fragen", charsLeft: (n) => `Noch ${n} Zeichen`, hint: "Enter zum Senden. Umschalt und Enter für eine neue Zeile.", expand: "Chat vergrößern", shrink: "Chat verkleinern", attention: "Braucht deine Aufmerksamkeit", failed: (p, t) => `„${t}“ wurde nicht auf ${p} veröffentlicht.`, reconnect: (p) => `Bei ${p} musst du dich neu anmelden.`, expiring: (p, d) => `Deine ${p}-Verbindung endet in ${d} ${d === 1 ? "Tag" : "Tagen"}.`, retry: "Erneut versuchen", retrying: "Wird erneut versucht", retried: (p) => `Erneut an ${p} gesendet. Ich behalte es im Blick.`, retryFailed: "Der neue Versuch hat nicht geklappt. Versuch es unter Inhalte.", reconnectBtn: "Neu verbinden", seeAll: "In Inhalte ansehen", conversation: "Gespräch mit Pip", dismiss: "Schließen" },
  pt: { saidYou: "Você disse", saidPip: "Pip disse", newChat: "Nova conversa", newChatDone: "Nova conversa iniciada", copy: "Copiar resposta", copied: "Copiado", jump: "Ir para a última mensagem", welcome: "Oi, eu sou o Pip", popular: "Perguntas frequentes", charsLeft: (n) => `Restam ${n} caracteres`, hint: "Enter para enviar. Shift e Enter para nova linha.", expand: "Aumentar o chat", shrink: "Diminuir o chat", attention: "Precisa da sua atenção", failed: (p, t) => `"${t}" não foi para o ${p}.`, reconnect: (p) => `O ${p} pede que você entre de novo.`, expiring: (p, d) => `Sua conexão com o ${p} termina em ${d} ${d === 1 ? "dia" : "dias"}.`, retry: "Tentar de novo", retrying: "Tentando de novo", retried: (p) => `Enviado de novo para o ${p}. Vou acompanhar.`, retryFailed: "A nova tentativa não deu certo. Tente pelo Conteúdo.", reconnectBtn: "Reconectar", seeAll: "Ver em Conteúdo", conversation: "Conversa com o Pip", dismiss: "Fechar" },
  ar: { saidYou: "أنت قلت", saidPip: "قال Pip", newChat: "محادثة جديدة", newChatDone: "بدأت محادثة جديدة", copy: "نسخ الإجابة", copied: "تم النسخ", jump: "الانتقال إلى أحدث رسالة", welcome: "مرحبًا، أنا Pip", popular: "أسئلة شائعة", charsLeft: (n) => `متبقٍ ${n} حرفًا`, hint: "Enter للإرسال. Shift وEnter لسطر جديد.", expand: "تكبير المحادثة", shrink: "تصغير المحادثة", attention: "يحتاج إلى انتباهك", failed: (p, t) => `لم يُنشر "${t}" على ${p}.`, reconnect: (p) => `يطلب ${p} تسجيل الدخول مرة أخرى.`, expiring: (p, d) => `ينتهي اتصالك بـ ${p} خلال ${d} يوم.`, retry: "إعادة المحاولة", retrying: "جارٍ إعادة المحاولة", retried: (p) => `أُرسل إلى ${p} مرة أخرى. سأتابعه.`, retryFailed: "لم تنجح إعادة المحاولة. جرّب من صفحة المحتوى.", reconnectBtn: "إعادة الربط", seeAll: "عرض في المحتوى", conversation: "محادثة مع Pip", dismiss: "إغلاق" },
  zh: { saidYou: "你说", saidPip: "Pip 说", newChat: "新对话", newChatDone: "已开始新对话", copy: "复制回答", copied: "已复制", jump: "跳到最新消息", welcome: "你好，我是 Pip", popular: "常见问题", charsLeft: (n) => `还可输入 ${n} 个字符`, hint: "按 Enter 发送，按 Shift + Enter 换行。", expand: "放大聊天窗口", shrink: "缩小聊天窗口", attention: "需要你处理", failed: (p, t) => `“${t}”没有发布到 ${p}。`, reconnect: (p) => `${p} 需要你重新登录。`, expiring: (p, d) => `你的 ${p} 连接将在 ${d} 天后失效。`, retry: "重试", retrying: "正在重试", retried: (p) => `已重新发送到 ${p}，我会继续关注。`, retryFailed: "重试没有成功，请到内容页再试。", reconnectBtn: "重新连接", seeAll: "在内容页查看", conversation: "与 Pip 的对话", dismiss: "关闭" },
  ja: { saidYou: "あなたの発言", saidPip: "Pip の発言", newChat: "新しいチャット", newChatDone: "新しいチャットを始めました", copy: "回答をコピー", copied: "コピーしました", jump: "最新のメッセージへ移動", welcome: "こんにちは、Pip です", popular: "よくある質問", charsLeft: (n) => `残り ${n} 文字`, hint: "Enter で送信、Shift + Enter で改行。", expand: "チャットを大きくする", shrink: "チャットを小さくする", attention: "対応が必要です", failed: (p, t) => `「${t}」は ${p} に投稿されませんでした。`, reconnect: (p) => `${p} に再度ログインしてください。`, expiring: (p, d) => `${p} の接続はあと ${d} 日で切れます。`, retry: "再試行", retrying: "再試行中", retried: (p) => `${p} にもう一度送信しました。様子を見ておきます。`, retryFailed: "再試行できませんでした。コンテンツから再度お試しください。", reconnectBtn: "再接続", seeAll: "コンテンツで見る", conversation: "Pip との会話", dismiss: "閉じる" },
  ru: { saidYou: "Вы написали", saidPip: "Pip ответил", newChat: "Новый чат", newChatDone: "Начат новый чат", copy: "Скопировать ответ", copied: "Скопировано", jump: "К последнему сообщению", welcome: "Привет, я Pip", popular: "Частые вопросы", charsLeft: (n) => `Осталось символов: ${n}`, hint: "Enter, чтобы отправить. Shift и Enter для новой строки.", expand: "Увеличить чат", shrink: "Уменьшить чат", attention: "Нужно ваше внимание", failed: (p, t) => `«${t}» не опубликовано в ${p}.`, reconnect: (p) => `${p} просит войти заново.`, expiring: (p, d) => `Подключение ${p} закончится через ${d} дн.`, retry: "Повторить", retrying: "Повторяем", retried: (p) => `Снова отправлено в ${p}. Я прослежу.`, retryFailed: "Повтор не удался. Попробуйте в разделе «Контент».", reconnectBtn: "Подключить заново", seeAll: "Открыть в «Контенте»", conversation: "Разговор с Pip", dismiss: "Закрыть" },
  id: { saidYou: "Kamu bilang", saidPip: "Pip bilang", newChat: "Chat baru", newChatDone: "Chat baru dimulai", copy: "Salin jawaban", copied: "Disalin", jump: "Ke pesan terbaru", welcome: "Hai, aku Pip", popular: "Pertanyaan populer", charsLeft: (n) => `Sisa ${n} karakter`, hint: "Enter untuk kirim. Shift dan Enter untuk baris baru.", expand: "Perbesar chat", shrink: "Perkecil chat", attention: "Perlu perhatianmu", failed: (p, t) => `"${t}" tidak terkirim ke ${p}.`, reconnect: (p) => `${p} minta kamu masuk lagi.`, expiring: (p, d) => `Koneksi ${p} kamu berakhir dalam ${d} hari.`, retry: "Coba lagi", retrying: "Mencoba lagi", retried: (p) => `Dikirim lagi ke ${p}. Aku pantau ya.`, retryFailed: "Percobaan ulang gagal. Coba lagi dari Konten.", reconnectBtn: "Hubungkan lagi", seeAll: "Lihat di Konten", conversation: "Percakapan dengan Pip", dismiss: "Tutup" },
  bn: { saidYou: "আপনি বললেন", saidPip: "Pip বলল", newChat: "নতুন চ্যাট", newChatDone: "নতুন চ্যাট শুরু হয়েছে", copy: "উত্তর কপি করুন", copied: "কপি হয়েছে", jump: "সর্বশেষ বার্তায় যান", welcome: "হাই, আমি Pip", popular: "জনপ্রিয় প্রশ্ন", charsLeft: (n) => `আর ${n}টি অক্ষর বাকি`, hint: "পাঠাতে Enter. নতুন লাইনের জন্য Shift আর Enter.", expand: "চ্যাট বড় করুন", shrink: "চ্যাট ছোট করুন", attention: "আপনার মনোযোগ দরকার", failed: (p, t) => `"${t}" ${p}-এ যায়নি।`, reconnect: (p) => `${p}-এ আবার সাইন ইন করতে হবে।`, expiring: (p, d) => `আপনার ${p} সংযোগ ${d} দিনে শেষ হবে।`, retry: "আবার চেষ্টা করুন", retrying: "আবার চেষ্টা চলছে", retried: (p) => `${p}-এ আবার পাঠানো হয়েছে। আমি নজর রাখব।`, retryFailed: "আবার চেষ্টা কাজ করেনি। Content থেকে চেষ্টা করুন।", reconnectBtn: "আবার যুক্ত করুন", seeAll: "Content-এ দেখুন", conversation: "Pip-এর সাথে কথোপকথন", dismiss: "বন্ধ করুন" },
};

/**
 * Pip as a creator assistant (1123): starter questions about the person's own numbers, shown in the studio
 * when signed in. English only for now: the record lookups are planned from English wording, so a translated
 * starter could miss its tool. Other languages keep the help-centre suggestions.
 */
export const PIP_DATA: Partial<Record<Lang, { yours: string; suggestions: string[]; worth: string; ask: string }>> = {
  en: {
    yours: "Ask about your numbers",
    suggestions: [
      "How many views did I get this week?",
      "Compare Instagram and YouTube over the last 30 days",
      "When is my best time to post?",
      "Am I posting consistently?",
      "Give me a full performance report for the last 90 days",
    ],
    worth: "Worth a look",
    ask: "Tell me more",
  },
};

/**
 * Pip's welcome (R1189): four topics instead of a long list, each with its three most asked questions and the
 * rest one tap away. The questions are sent as the person's own message, so Pip answers them like anything typed.
 * Analytics questions stay in English in every language: the record lookups are planned from English wording
 * (see PIP_DATA), and Pip still answers in the language picked below the composer.
 */
export type PipTopicId = "analytics" | "publishing" | "billing" | "human";
export type PipTopic = { id: PipTopicId; title: string; line: string; questions: string[]; more: string[] };
type HomeWords = {
  ask: string; label: string; more: string; fewer: string; back: string; signIn: string; signInBtn: string;
  analytics: [string, string]; publishing: [string, string, string[]]; billing: [string, string, string[]]; human: [string, string, string[]];
};
const HOME: Record<Lang, HomeWords> = {
  en: {
    ask: "What can I help you with today?", label: "Help topics", more: "More questions", fewer: "Fewer questions", back: "All topics",
    signIn: "Sign in and I'll answer from your real numbers.", signInBtn: "Sign in",
    analytics: ["Your Analytics", "Views, reach, growth, engagement and performance."],
    publishing: ["Publishing & Content", "Failed posts, scheduling, captions and content creation.", ["Why did my post fail?", "Where can I see scheduled posts?", "How do I improve my caption?"]],
    billing: ["Account & Billing", "Subscription plans, payments, invoices and account settings.", ["How do I change my plan?", "Where can I find my invoices?", "Why did my payment fail?"]],
    human: ["Human Support", "Connect with an Outlly support specialist.", ["Connect me with a support specialist.", "Check my existing support ticket."]],
  },
  hi: {
    ask: "आज मैं आपकी किस चीज़ में मदद करूँ?", label: "मदद के विषय", more: "और सवाल", fewer: "कम सवाल", back: "सभी विषय",
    signIn: "साइन इन करें, फिर मैं आपके असली आंकड़ों से जवाब दूँगा।", signInBtn: "साइन इन करें",
    analytics: ["आपके एनालिटिक्स", "व्यूज़, रीच, ग्रोथ, एंगेजमेंट और परफ़ॉर्मेंस।"],
    publishing: ["पब्लिशिंग और कंटेंट", "फेल पोस्ट, शेड्यूलिंग, कैप्शन और कंटेंट बनाना।", ["मेरी पोस्ट फेल क्यों हुई?", "शेड्यूल की गई पोस्ट कहाँ देखूँ?", "मैं अपना कैप्शन कैसे बेहतर करूँ?"]],
    billing: ["अकाउंट और बिलिंग", "सब्सक्रिप्शन प्लान, पेमेंट, इनवॉइस और अकाउंट सेटिंग्स।", ["मैं अपना प्लान कैसे बदलूँ?", "मेरे इनवॉइस कहाँ मिलेंगे?", "मेरा पेमेंट फेल क्यों हुआ?"]],
    human: ["इंसानी सपोर्ट", "Outlly के सपोर्ट विशेषज्ञ से जुड़ें।", ["मुझे सपोर्ट विशेषज्ञ से जोड़ें।", "मेरा मौजूदा सपोर्ट टिकट देखें।"]],
  },
  es: {
    ask: "¿En qué te puedo ayudar hoy?", label: "Temas de ayuda", more: "Más preguntas", fewer: "Menos preguntas", back: "Todos los temas",
    signIn: "Inicia sesión y te respondo con tus números reales.", signInBtn: "Iniciar sesión",
    analytics: ["Tus estadísticas", "Vistas, alcance, crecimiento, interacción y rendimiento."],
    publishing: ["Publicación y contenido", "Publicaciones fallidas, programación, textos y creación de contenido.", ["¿Por qué falló mi publicación?", "¿Dónde veo mis publicaciones programadas?", "¿Cómo mejoro el texto de mi publicación?"]],
    billing: ["Cuenta y facturación", "Planes, pagos, facturas y ajustes de la cuenta.", ["¿Cómo cambio mi plan?", "¿Dónde encuentro mis facturas?", "¿Por qué falló mi pago?"]],
    human: ["Soporte humano", "Habla con un especialista de soporte de Outlly.", ["Conéctame con un especialista de soporte.", "Revisa mi ticket de soporte abierto."]],
  },
  fr: {
    ask: "Comment puis-je t'aider aujourd'hui ?", label: "Sujets d'aide", more: "Plus de questions", fewer: "Moins de questions", back: "Tous les sujets",
    signIn: "Connecte-toi et je réponds avec tes vrais chiffres.", signInBtn: "Se connecter",
    analytics: ["Tes statistiques", "Vues, portée, croissance, engagement et performances."],
    publishing: ["Publication et contenu", "Publications échouées, programmation, légendes et création de contenu.", ["Pourquoi ma publication a échoué ?", "Où voir mes publications programmées ?", "Comment améliorer ma légende ?"]],
    billing: ["Compte et facturation", "Abonnements, paiements, factures et réglages du compte.", ["Comment changer d'abonnement ?", "Où trouver mes factures ?", "Pourquoi mon paiement a échoué ?"]],
    human: ["Assistance humaine", "Parle à un spécialiste de l'assistance Outlly.", ["Mets-moi en contact avec un spécialiste de l'assistance.", "Vérifie mon ticket d'assistance en cours."]],
  },
  de: {
    ask: "Wobei kann ich dir heute helfen?", label: "Hilfethemen", more: "Mehr Fragen", fewer: "Weniger Fragen", back: "Alle Themen",
    signIn: "Melde dich an, dann antworte ich mit deinen echten Zahlen.", signInBtn: "Anmelden",
    analytics: ["Deine Statistiken", "Aufrufe, Reichweite, Wachstum, Interaktion und Leistung."],
    publishing: ["Veröffentlichen und Inhalte", "Fehlgeschlagene Posts, Planung, Captions und Inhalte erstellen.", ["Warum ist mein Post fehlgeschlagen?", "Wo sehe ich geplante Posts?", "Wie verbessere ich meine Caption?"]],
    billing: ["Konto und Abrechnung", "Abos, Zahlungen, Rechnungen und Kontoeinstellungen.", ["Wie ändere ich mein Abo?", "Wo finde ich meine Rechnungen?", "Warum ist meine Zahlung fehlgeschlagen?"]],
    human: ["Persönlicher Support", "Sprich mit einer Fachperson aus dem Outlly-Support.", ["Verbinde mich mit einer Support-Fachperson.", "Prüfe mein offenes Support-Ticket."]],
  },
  pt: {
    ask: "Como posso te ajudar hoje?", label: "Temas de ajuda", more: "Mais perguntas", fewer: "Menos perguntas", back: "Todos os temas",
    signIn: "Entre na conta e eu respondo com seus números reais.", signInBtn: "Entrar",
    analytics: ["Suas estatísticas", "Visualizações, alcance, crescimento, engajamento e desempenho."],
    publishing: ["Publicação e conteúdo", "Posts com falha, agendamento, legendas e criação de conteúdo.", ["Por que meu post falhou?", "Onde vejo os posts agendados?", "Como melhoro minha legenda?"]],
    billing: ["Conta e cobrança", "Planos, pagamentos, faturas e configurações da conta.", ["Como mudo meu plano?", "Onde encontro minhas faturas?", "Por que meu pagamento falhou?"]],
    human: ["Suporte humano", "Fale com um especialista do suporte da Outlly.", ["Me conecte com um especialista do suporte.", "Ver meu chamado de suporte aberto."]],
  },
  ar: {
    ask: "كيف يمكنني مساعدتك اليوم؟", label: "مواضيع المساعدة", more: "أسئلة أخرى", fewer: "أسئلة أقل", back: "كل المواضيع",
    signIn: "سجّل الدخول وسأجيبك من أرقامك الحقيقية.", signInBtn: "تسجيل الدخول",
    analytics: ["إحصاءاتك", "المشاهدات والوصول والنمو والتفاعل والأداء."],
    publishing: ["النشر والمحتوى", "المنشورات الفاشلة والجدولة والتعليقات وصناعة المحتوى.", ["لماذا فشل منشوري؟", "أين أرى المنشورات المجدولة؟", "كيف أحسّن نص منشوري؟"]],
    billing: ["الحساب والفوترة", "الخطط والمدفوعات والفواتير وإعدادات الحساب.", ["كيف أغيّر خطتي؟", "أين أجد فواتيري؟", "لماذا فشلت عملية الدفع؟"]],
    human: ["الدعم البشري", "تواصل مع أحد متخصصي الدعم في Outlly.", ["أوصلني بأحد متخصصي الدعم.", "تحقق من تذكرة الدعم الحالية."]],
  },
  zh: {
    ask: "今天我能帮你做什么？", label: "帮助主题", more: "更多问题", fewer: "收起问题", back: "全部主题",
    signIn: "登录后，我会用你的真实数据回答。", signInBtn: "登录",
    analytics: ["你的数据分析", "播放量、覆盖、增长、互动和表现。"],
    publishing: ["发布与内容", "发布失败、定时发布、文案和内容创作。", ["我的帖子为什么发布失败？", "在哪里查看已定时的帖子？", "怎样改进我的文案？"]],
    billing: ["账户与账单", "订阅方案、付款、发票和账户设置。", ["怎样更换我的方案？", "在哪里找到我的发票？", "我的付款为什么失败？"]],
    human: ["人工支持", "联系 Outlly 支持专员。", ["帮我联系支持专员。", "查看我现有的支持工单。"]],
  },
  ja: {
    ask: "今日はどんなことをお手伝いしましょうか？", label: "ヘルプのトピック", more: "ほかの質問", fewer: "質問を閉じる", back: "すべてのトピック",
    signIn: "ログインすると、実際の数値をもとにお答えします。", signInBtn: "ログイン",
    analytics: ["アナリティクス", "再生数、リーチ、成長、エンゲージメント、パフォーマンス。"],
    publishing: ["投稿とコンテンツ", "投稿の失敗、予約投稿、キャプション、コンテンツ作成。", ["投稿が失敗したのはなぜ？", "予約した投稿はどこで見られる？", "キャプションを良くするには？"]],
    billing: ["アカウントと請求", "プラン、支払い、請求書、アカウント設定。", ["プランを変更するには？", "請求書はどこにある？", "支払いが失敗したのはなぜ？"]],
    human: ["担当者サポート", "Outlly のサポート担当者につなぎます。", ["サポート担当者につないでください。", "今のサポートチケットを確認したい。"]],
  },
  ru: {
    ask: "Чем я могу помочь сегодня?", label: "Темы помощи", more: "Ещё вопросы", fewer: "Меньше вопросов", back: "Все темы",
    signIn: "Войдите, и я отвечу по вашим реальным цифрам.", signInBtn: "Войти",
    analytics: ["Ваша аналитика", "Просмотры, охват, рост, вовлечённость и результаты."],
    publishing: ["Публикации и контент", "Неудачные публикации, расписание, подписи и создание контента.", ["Почему моя публикация не вышла?", "Где посмотреть запланированные публикации?", "Как улучшить подпись к посту?"]],
    billing: ["Аккаунт и оплата", "Тарифы, платежи, счета и настройки аккаунта.", ["Как сменить тариф?", "Где найти мои счета?", "Почему не прошёл платёж?"]],
    human: ["Живая поддержка", "Свяжитесь со специалистом поддержки Outlly.", ["Соедините меня со специалистом поддержки.", "Проверить мой открытый запрос в поддержку."]],
  },
  id: {
    ask: "Ada yang bisa aku bantu hari ini?", label: "Topik bantuan", more: "Pertanyaan lain", fewer: "Lebih sedikit", back: "Semua topik",
    signIn: "Masuk dulu, nanti aku jawab dari angka aslimu.", signInBtn: "Masuk",
    analytics: ["Analitikmu", "Tayangan, jangkauan, pertumbuhan, interaksi dan performa."],
    publishing: ["Posting dan konten", "Posting gagal, penjadwalan, caption dan pembuatan konten.", ["Kenapa postinganku gagal?", "Di mana aku lihat postingan terjadwal?", "Bagaimana memperbaiki caption-ku?"]],
    billing: ["Akun dan tagihan", "Paket langganan, pembayaran, invoice dan pengaturan akun.", ["Bagaimana cara ganti paket?", "Di mana invoice-ku?", "Kenapa pembayaranku gagal?"]],
    human: ["Dukungan manusia", "Terhubung dengan spesialis dukungan Outlly.", ["Hubungkan aku dengan spesialis dukungan.", "Cek tiket dukunganku yang ada."]],
  },
  bn: {
    ask: "আজ আমি কীভাবে সাহায্য করতে পারি?", label: "সাহায্যের বিষয়", more: "আরও প্রশ্ন", fewer: "কম প্রশ্ন", back: "সব বিষয়",
    signIn: "সাইন ইন করুন, তারপর আপনার আসল সংখ্যা থেকে উত্তর দেব।", signInBtn: "সাইন ইন",
    analytics: ["আপনার অ্যানালিটিক্স", "ভিউ, রিচ, বৃদ্ধি, এনগেজমেন্ট আর পারফরম্যান্স।"],
    publishing: ["পাবলিশিং ও কনটেন্ট", "ব্যর্থ পোস্ট, শিডিউলিং, ক্যাপশন আর কনটেন্ট তৈরি।", ["আমার পোস্ট কেন ব্যর্থ হলো?", "শিডিউল করা পোস্ট কোথায় দেখব?", "ক্যাপশন কীভাবে আরও ভালো করব?"]],
    billing: ["অ্যাকাউন্ট ও বিলিং", "সাবস্ক্রিপশন প্ল্যান, পেমেন্ট, ইনভয়েস আর অ্যাকাউন্ট সেটিংস।", ["প্ল্যান কীভাবে বদলাব?", "আমার ইনভয়েস কোথায় পাব?", "আমার পেমেন্ট কেন ব্যর্থ হলো?"]],
    human: ["মানুষের সাপোর্ট", "Outlly-এর সাপোর্ট বিশেষজ্ঞের সঙ্গে যুক্ত হন।", ["আমাকে সাপোর্ট বিশেষজ্ঞের সঙ্গে যুক্ত করুন।", "আমার চালু সাপোর্ট টিকিট দেখুন।"]],
  },
};
/** The questions that used to sit in the long welcome list live on under "More questions", so none is lost. */
const ANALYTICS_QS = ["How many views did I get this week?", "Compare my Instagram and YouTube performance.", "When is my best time to post?"];
const MORE_EN: Record<Exclude<PipTopicId, "analytics">, string[]> = {
  publishing: ["My upload is stuck. What can I do?"],
  billing: ["How do I cancel my subscription?", "Can I get a refund?", "Which payment methods do you accept?", "How do I reset my password?", "How do I change the email on my account?"],
  human: [],
};
export type PipHome = Omit<HomeWords, "analytics" | "publishing" | "billing" | "human"> & { topics: PipTopic[] };
export function pipHome(l: Lang): PipHome {
  const w = HOME[l] ?? HOME.en;
  const pd = PIP_DATA.en!.suggestions;
  const extra = (id: Exclude<PipTopicId, "analytics">) => (l === "en" ? MORE_EN[id] : id === "billing" ? [T[l].suggestions[0]] : []);
  const { analytics, publishing, billing, human, ...words } = w;
  return {
    ...words,
    topics: [
      { id: "analytics", title: analytics[0], line: analytics[1], questions: ANALYTICS_QS, more: pd.filter((q) => !/views did I get|Compare|best time/i.test(q)) },
      { id: "publishing", title: publishing[0], line: publishing[1], questions: publishing[2], more: extra("publishing") },
      { id: "billing", title: billing[0], line: billing[1], questions: billing[2], more: extra("billing") },
      { id: "human", title: human[0], line: human[1], questions: human[2], more: extra("human") },
    ],
  };
}

/**
 * Resolve Conversation (1126; R1311 without the transcript email). Languages without an entry use English.
 * R1311: confirmTitle/confirmBody back the "Resolve this conversation?" dialog, endTitle/endBody/end/ended the
 * "End this conversation?" dialog. doneBody keeps its argument for older saved strings; the address is never shown.
 */
export type ResolveT = {
  reply: string; ask: string; resolve: string; sending: string; keep: string; kept: string; visitor: string;
  doneTitle: string; doneBody: (to: string) => string; reopen: string; reopening: string; reopened: string;
  status: string; retry: string; failed: string; announce: string;
  confirmTitle: string; confirmBody: string; endTitle: string; endBody: string; end: string; ending: string; ended: string;
};
export const PIP_RESOLVE: Partial<Record<Lang, ResolveT>> & { en: ResolveT } = {
  en: {
    reply: "Glad I could help!",
    ask: "Has your issue been resolved? You can mark this conversation as resolved; it stays saved under Help centre.",
    resolve: "Resolve Chat",
    sending: "Resolving",
    keep: "Continue Chat",
    kept: "Sure. What else can I help with?",
    visitor: "Glad I could help! If anything else comes up, just ask.",
    doneTitle: "Conversation resolved!",
    doneBody: () => "Your support conversation has been marked as resolved. Its history stays saved under Help centre, Your Pip conversations.",
    reopen: "Reopen Conversation",
    reopening: "Reopening",
    reopened: "Conversation reopened. What else can I help with?",
    status: "Resolved",
    retry: "Try again",
    failed: "We couldn't resolve the conversation just now. It is still open and nothing was lost. Try again in a moment.",
    announce: "Conversation resolved. Its history is saved.",
    confirmTitle: "Resolve this conversation?",
    confirmBody: "Are you sure your issue has been resolved?",
    endTitle: "End this conversation?",
    endBody: "Are you sure you want to end your current support conversation?",
    end: "End Chat",
    ending: "Ending",
    ended: "Your conversation has ended. Its history is saved under Help centre.",
  },
  hi: {
    reply: "खुशी हुई कि मैं मदद कर सका!",
    ask: "क्या आपकी समस्या हल हो गई? आप इस बातचीत को हल के रूप में चिह्नित कर सकते हैं; यह हेल्प सेंटर में सेव रहेगी।",
    resolve: "चैट हल करें",
    sending: "हल कर रहे हैं",
    keep: "चैट जारी रखें",
    kept: "ज़रूर। और किसमें मदद करूँ?",
    visitor: "खुशी हुई कि मैं मदद कर सका! कुछ और हो तो बस पूछिए।",
    doneTitle: "बातचीत हल हो गई!",
    doneBody: () => "आपकी सपोर्ट बातचीत हल के रूप में चिह्नित कर दी गई है। इसका इतिहास हेल्प सेंटर, आपकी Pip बातचीतें में सेव रहेगा।",
    reopen: "बातचीत फिर से खोलें",
    reopening: "खोल रहे हैं",
    reopened: "बातचीत फिर से खुल गई। और किसमें मदद करूँ?",
    status: "हल हो गई",
    retry: "फिर से कोशिश करें",
    failed: "अभी बातचीत हल नहीं की जा सकी। यह अभी भी खुली है और कुछ भी नहीं खोया। थोड़ी देर में फिर कोशिश करें।",
    announce: "बातचीत हल हो गई। इसका इतिहास सेव है।",
    confirmTitle: "इस बातचीत को हल करें?",
    confirmBody: "क्या आप सुनिश्चित हैं कि आपकी समस्या हल हो गई है?",
    endTitle: "इस बातचीत को खत्म करें?",
    endBody: "क्या आप सुनिश्चित हैं कि आप अपनी वर्तमान सपोर्ट बातचीत खत्म करना चाहते हैं?",
    end: "चैट खत्म करें",
    ending: "खत्म कर रहे हैं",
    ended: "आपकी बातचीत खत्म हो गई। इसका इतिहास हेल्प सेंटर में सेव है।",
  },
};
export const resolveT = (l: Lang): ResolveT => PIP_RESOLVE[l] ?? PIP_RESOLVE.en;

/**
 * R1365 photos in the chat: the composer's attach button, the preview strip, the viewer and Pip's reply to a
 * message that is only photos. Every language is filled in; photoT() falls back to English key by key, so a key
 * added later in English only still shows words.
 */
export type PhotoT = {
  attach: string; signedOut: string; strip: string; remove: (i: number) => string; uploading: (pct: number) => string;
  failed: string; retry: string; tooMany: (max: number) => string; type: string; size: string; heic: string; network: string;
  wait: string; drop: string; added: (n: number) => string; alt: (i: number, n: number) => string; pending: (i: number, n: number) => string;
  close: string; prev: string; next: string; broken: string; ack: (n: number) => string;
};
export const PHOTO_T: Partial<Record<Lang, Partial<PhotoT>>> & { en: PhotoT } = {
  en: {
    attach: "Add photos", signedOut: "Sign in to send photos.", strip: "Photos to send", remove: (i) => `Remove photo ${i}`,
    uploading: (p) => `Uploading, ${p}%`, failed: "Upload failed", retry: "Try again", tooMany: (m) => `You can send up to ${m} photos in one message.`,
    type: "That file isn't a photo we can take. Send a JPEG, PNG or WebP.", size: "That photo is over 8 MB. Pick a smaller one.",
    heic: "This browser can't open that photo. Save it as a JPEG or PNG and try again.", network: "The upload stopped. Check your connection and try again.",
    wait: "Wait for the photos to finish uploading.", drop: "Drop photos here to add them", added: (n) => (n === 1 ? "1 photo added" : `${n} photos added`),
    alt: (i, n) => `Photo you sent, ${i} of ${n}`, pending: (i, n) => `Photo ${i} of ${n}`,
    close: "Close photo", prev: "Previous photo", next: "Next photo", broken: "This photo couldn't load.",
    ack: (n) => `Thanks, I've got your ${n === 1 ? "photo" : "photos"}. I can't look at photos myself, so tell me in a few words what's wrong, or talk to a person. A support specialist will see ${n === 1 ? "it" : "them"} in this chat.`,
  },
  hi: {
    attach: "फ़ोटो जोड़ें", signedOut: "फ़ोटो भेजने के लिए साइन इन करें।", strip: "भेजी जाने वाली फ़ोटो", remove: (i) => `फ़ोटो ${i} हटाएं`,
    uploading: (p) => `अपलोड हो रहा है, ${p}%`, failed: "अपलोड नहीं हुआ", retry: "फिर कोशिश करें", tooMany: (m) => `एक संदेश में ज़्यादा से ज़्यादा ${m} फ़ोटो भेज सकते हैं।`,
    type: "यह फ़ाइल ऐसी फ़ोटो नहीं है जिसे हम ले सकें। JPEG, PNG या WebP भेजें।", size: "यह फ़ोटो 8 MB से बड़ी है। कोई छोटी फ़ोटो चुनें।",
    heic: "यह ब्राउज़र इस फ़ोटो को नहीं खोल सकता। इसे JPEG या PNG में सेव करके फिर कोशिश करें।", network: "अपलोड रुक गया। अपना कनेक्शन देखें और फिर कोशिश करें।",
    wait: "फ़ोटो अपलोड होने तक रुकें।", drop: "फ़ोटो जोड़ने के लिए यहां छोड़ें", added: (n) => `${n} फ़ोटो जोड़ी गई`,
    alt: (i, n) => `आपकी भेजी फ़ोटो, ${n} में से ${i}`, pending: (i, n) => `फ़ोटो ${i}, कुल ${n}`,
    close: "फ़ोटो बंद करें", prev: "पिछली फ़ोटो", next: "अगली फ़ोटो", broken: "यह फ़ोटो लोड नहीं हो पाई।",
    ack: () => "धन्यवाद, आपकी फ़ोटो मिल गई। मैं खुद फ़ोटो नहीं देख सकता, इसलिए कुछ शब्दों में बताएं कि क्या गड़बड़ है, या किसी व्यक्ति से बात करें। सपोर्ट टीम इस चैट में फ़ोटो देख पाएगी।",
  },
  es: {
    attach: "Añadir fotos", signedOut: "Inicia sesión para enviar fotos.", strip: "Fotos para enviar", remove: (i) => `Quitar la foto ${i}`,
    uploading: (p) => `Subiendo, ${p}%`, failed: "No se pudo subir", retry: "Reintentar", tooMany: (m) => `Puedes enviar hasta ${m} fotos en un mensaje.`,
    type: "Ese archivo no es una foto que podamos aceptar. Envía un JPEG, PNG o WebP.", size: "Esa foto pesa más de 8 MB. Elige una más pequeña.",
    heic: "Este navegador no puede abrir esa foto. Guárdala como JPEG o PNG e inténtalo de nuevo.", network: "La subida se detuvo. Revisa tu conexión e inténtalo de nuevo.",
    wait: "Espera a que terminen de subirse las fotos.", drop: "Suelta las fotos aquí para añadirlas", added: (n) => (n === 1 ? "1 foto añadida" : `${n} fotos añadidas`),
    alt: (i, n) => `Foto que enviaste, ${i} de ${n}`, pending: (i, n) => `Foto ${i} de ${n}`,
    close: "Cerrar la foto", prev: "Foto anterior", next: "Foto siguiente", broken: "Esta foto no se pudo cargar.",
    ack: (n) => `Gracias, recibí tu${n === 1 ? " foto" : "s fotos"}. Yo no puedo ver fotos, así que cuéntame en pocas palabras qué pasa, o habla con una persona. Un especialista de soporte ${n === 1 ? "la" : "las"} verá en este chat.`,
  },
  fr: {
    attach: "Ajouter des photos", signedOut: "Connecte-toi pour envoyer des photos.", strip: "Photos à envoyer", remove: (i) => `Retirer la photo ${i}`,
    uploading: (p) => `Envoi, ${p} %`, failed: "Échec de l'envoi", retry: "Réessayer", tooMany: (m) => `Tu peux envoyer jusqu'à ${m} photos par message.`,
    type: "Ce fichier n'est pas une photo que nous acceptons. Envoie un JPEG, PNG ou WebP.", size: "Cette photo dépasse 8 Mo. Choisis-en une plus légère.",
    heic: "Ce navigateur ne peut pas ouvrir cette photo. Enregistre-la en JPEG ou PNG et réessaie.", network: "L'envoi s'est arrêté. Vérifie ta connexion et réessaie.",
    wait: "Attends que les photos aient fini de s'envoyer.", drop: "Dépose les photos ici pour les ajouter", added: (n) => (n === 1 ? "1 photo ajoutée" : `${n} photos ajoutées`),
    alt: (i, n) => `Photo que tu as envoyée, ${i} sur ${n}`, pending: (i, n) => `Photo ${i} sur ${n}`,
    close: "Fermer la photo", prev: "Photo précédente", next: "Photo suivante", broken: "Cette photo n'a pas pu se charger.",
    ack: (n) => `Merci, j'ai bien reçu ta${n === 1 ? " photo" : "s photos"}. Je ne peux pas regarder les photos moi-même : dis-moi en quelques mots ce qui ne va pas, ou parle à une personne. Un spécialiste du support ${n === 1 ? "la" : "les"} verra dans ce chat.`,
  },
  de: {
    attach: "Fotos hinzufügen", signedOut: "Melde dich an, um Fotos zu senden.", strip: "Fotos zum Senden", remove: (i) => `Foto ${i} entfernen`,
    uploading: (p) => `Wird hochgeladen, ${p} %`, failed: "Hochladen fehlgeschlagen", retry: "Erneut versuchen", tooMany: (m) => `Du kannst bis zu ${m} Fotos in einer Nachricht senden.`,
    type: "Diese Datei ist kein Foto, das wir annehmen. Sende ein JPEG, PNG oder WebP.", size: "Dieses Foto ist größer als 8 MB. Wähle ein kleineres.",
    heic: "Dieser Browser kann das Foto nicht öffnen. Speichere es als JPEG oder PNG und versuch es noch einmal.", network: "Das Hochladen wurde unterbrochen. Prüfe deine Verbindung und versuch es noch einmal.",
    wait: "Warte, bis die Fotos hochgeladen sind.", drop: "Fotos hier ablegen, um sie hinzuzufügen", added: (n) => (n === 1 ? "1 Foto hinzugefügt" : `${n} Fotos hinzugefügt`),
    alt: (i, n) => `Von dir gesendetes Foto, ${i} von ${n}`, pending: (i, n) => `Foto ${i} von ${n}`,
    close: "Foto schließen", prev: "Vorheriges Foto", next: "Nächstes Foto", broken: "Dieses Foto konnte nicht geladen werden.",
    ack: (n) => `Danke, ${n === 1 ? "dein Foto ist" : "deine Fotos sind"} angekommen. Ich kann mir Fotos selbst nicht ansehen. Beschreib mir kurz, was nicht stimmt, oder sprich mit einer Person. Ein Support-Mitarbeiter sieht ${n === 1 ? "es" : "sie"} in diesem Chat.`,
  },
  pt: {
    attach: "Adicionar fotos", signedOut: "Entre na sua conta para enviar fotos.", strip: "Fotos para enviar", remove: (i) => `Remover a foto ${i}`,
    uploading: (p) => `Enviando, ${p}%`, failed: "O envio falhou", retry: "Tentar de novo", tooMany: (m) => `Você pode enviar até ${m} fotos em uma mensagem.`,
    type: "Esse arquivo não é uma foto que aceitamos. Envie um JPEG, PNG ou WebP.", size: "Essa foto tem mais de 8 MB. Escolha uma menor.",
    heic: "Este navegador não consegue abrir essa foto. Salve como JPEG ou PNG e tente de novo.", network: "O envio parou. Confira sua conexão e tente de novo.",
    wait: "Espere as fotos terminarem de enviar.", drop: "Solte as fotos aqui para adicionar", added: (n) => (n === 1 ? "1 foto adicionada" : `${n} fotos adicionadas`),
    alt: (i, n) => `Foto que você enviou, ${i} de ${n}`, pending: (i, n) => `Foto ${i} de ${n}`,
    close: "Fechar a foto", prev: "Foto anterior", next: "Próxima foto", broken: "Esta foto não carregou.",
    ack: (n) => `Obrigado, recebi sua${n === 1 ? " foto" : "s fotos"}. Eu não consigo ver fotos, então me conte em poucas palavras o que está errado, ou fale com uma pessoa. Um especialista do suporte vai ${n === 1 ? "vê-la" : "vê-las"} neste chat.`,
  },
  ar: {
    attach: "إضافة صور", signedOut: "سجّل الدخول لإرسال الصور.", strip: "صور للإرسال", remove: (i) => `إزالة الصورة ${i}`,
    uploading: (p) => `جارٍ الرفع، ${p}%`, failed: "تعذّر الرفع", retry: "إعادة المحاولة", tooMany: (m) => `يمكنك إرسال ${m} صور كحد أقصى في الرسالة الواحدة.`,
    type: "هذا الملف ليس صورة يمكننا قبولها. أرسل صورة JPEG أو PNG أو WebP.", size: "حجم هذه الصورة أكبر من 8 ميغابايت. اختر صورة أصغر.",
    heic: "لا يستطيع هذا المتصفح فتح هذه الصورة. احفظها بصيغة JPEG أو PNG وحاول مرة أخرى.", network: "توقّف الرفع. تحقّق من اتصالك وحاول مرة أخرى.",
    wait: "انتظر حتى يكتمل رفع الصور.", drop: "أفلت الصور هنا لإضافتها", added: (n) => `أُضيفت ${n} صورة`,
    alt: (i, n) => `صورة أرسلتها، ${i} من ${n}`, pending: (i, n) => `الصورة ${i} من ${n}`,
    close: "إغلاق الصورة", prev: "الصورة السابقة", next: "الصورة التالية", broken: "تعذّر تحميل هذه الصورة.",
    ack: () => "شكرًا، وصلتني الصورة. لا أستطيع رؤية الصور بنفسي، لذا أخبرني ببضع كلمات ما المشكلة، أو تحدّث إلى شخص. سيرى أحد مختصي الدعم الصورة في هذه المحادثة.",
  },
  zh: {
    attach: "添加照片", signedOut: "登录后才能发送照片。", strip: "待发送的照片", remove: (i) => `移除第 ${i} 张照片`,
    uploading: (p) => `正在上传，${p}%`, failed: "上传失败", retry: "重试", tooMany: (m) => `每条消息最多发送 ${m} 张照片。`,
    type: "这个文件不是我们能接收的照片。请发送 JPEG、PNG 或 WebP。", size: "这张照片超过 8 MB，请选一张小一些的。",
    heic: "这个浏览器打不开这张照片。请另存为 JPEG 或 PNG 后再试。", network: "上传中断了。请检查网络后再试。",
    wait: "请等照片上传完成。", drop: "把照片拖到这里即可添加", added: (n) => `已添加 ${n} 张照片`,
    alt: (i, n) => `你发送的照片，第 ${i} 张，共 ${n} 张`, pending: (i, n) => `第 ${i} 张照片，共 ${n} 张`,
    close: "关闭照片", prev: "上一张", next: "下一张", broken: "这张照片加载失败。",
    ack: () => "谢谢，照片已收到。我自己看不了照片，请用几句话说说出了什么问题，或者转人工。支持专员会在这个对话里看到照片。",
  },
  ja: {
    attach: "写真を追加", signedOut: "写真を送るにはログインしてください。", strip: "送信する写真", remove: (i) => `写真 ${i} を削除`,
    uploading: (p) => `アップロード中、${p}%`, failed: "アップロードできませんでした", retry: "再試行", tooMany: (m) => `1 つのメッセージで送れる写真は ${m} 枚までです。`,
    type: "このファイルは受け付けられる写真ではありません。JPEG、PNG、WebP を送ってください。", size: "この写真は 8 MB を超えています。小さい写真を選んでください。",
    heic: "このブラウザではこの写真を開けません。JPEG か PNG で保存してから、もう一度お試しください。", network: "アップロードが止まりました。接続を確認して、もう一度お試しください。",
    wait: "写真のアップロードが終わるまでお待ちください。", drop: "ここに写真をドロップして追加", added: (n) => `写真を ${n} 枚追加しました`,
    alt: (i, n) => `あなたが送った写真、${n} 枚中 ${i} 枚目`, pending: (i, n) => `写真、${n} 枚中 ${i} 枚目`,
    close: "写真を閉じる", prev: "前の写真", next: "次の写真", broken: "この写真を読み込めませんでした。",
    ack: () => "ありがとうございます。写真を受け取りました。私は写真を見ることができないので、何が問題か短く教えてください。担当者と話すこともできます。サポート担当者はこのチャットで写真を確認できます。",
  },
  ru: {
    attach: "Добавить фото", signedOut: "Войдите, чтобы отправлять фото.", strip: "Фото к отправке", remove: (i) => `Убрать фото ${i}`,
    uploading: (p) => `Загрузка, ${p}%`, failed: "Не удалось загрузить", retry: "Повторить", tooMany: (m) => `В одном сообщении можно отправить до ${m} фото.`,
    type: "Этот файл не подходит. Отправьте фото в формате JPEG, PNG или WebP.", size: "Это фото больше 8 МБ. Выберите поменьше.",
    heic: "Этот браузер не может открыть фото. Сохраните его в JPEG или PNG и попробуйте снова.", network: "Загрузка прервалась. Проверьте подключение и попробуйте снова.",
    wait: "Дождитесь, пока фото загрузятся.", drop: "Перетащите фото сюда, чтобы добавить", added: (n) => `Добавлено фото: ${n}`,
    alt: (i, n) => `Ваше фото, ${i} из ${n}`, pending: (i, n) => `Фото ${i} из ${n}`,
    close: "Закрыть фото", prev: "Предыдущее фото", next: "Следующее фото", broken: "Не удалось загрузить это фото.",
    ack: () => "Спасибо, фото получено. Сам я фото посмотреть не могу, поэтому опишите в двух словах, что не так, или поговорите с человеком. Специалист поддержки увидит фото в этом чате.",
  },
  id: {
    attach: "Tambah foto", signedOut: "Masuk untuk mengirim foto.", strip: "Foto yang akan dikirim", remove: (i) => `Hapus foto ${i}`,
    uploading: (p) => `Mengunggah, ${p}%`, failed: "Gagal mengunggah", retry: "Coba lagi", tooMany: (m) => `Kamu bisa mengirim sampai ${m} foto dalam satu pesan.`,
    type: "File itu bukan foto yang bisa kami terima. Kirim JPEG, PNG, atau WebP.", size: "Foto itu lebih dari 8 MB. Pilih yang lebih kecil.",
    heic: "Browser ini tidak bisa membuka foto itu. Simpan sebagai JPEG atau PNG, lalu coba lagi.", network: "Unggahan terhenti. Cek koneksimu, lalu coba lagi.",
    wait: "Tunggu sampai foto selesai diunggah.", drop: "Lepas foto di sini untuk menambahkannya", added: (n) => `${n} foto ditambahkan`,
    alt: (i, n) => `Foto yang kamu kirim, ${i} dari ${n}`, pending: (i, n) => `Foto ${i} dari ${n}`,
    close: "Tutup foto", prev: "Foto sebelumnya", next: "Foto berikutnya", broken: "Foto ini gagal dimuat.",
    ack: () => "Terima kasih, fotonya sudah aku terima. Aku tidak bisa melihat foto, jadi ceritakan singkat apa masalahnya, atau bicara dengan orang. Spesialis dukungan akan melihat fotonya di chat ini.",
  },
  bn: {
    attach: "ছবি যোগ করুন", signedOut: "ছবি পাঠাতে সাইন ইন করুন।", strip: "পাঠানোর ছবি", remove: (i) => `ছবি ${i} সরান`,
    uploading: (p) => `আপলোড হচ্ছে, ${p}%`, failed: "আপলোড হয়নি", retry: "আবার চেষ্টা করুন", tooMany: (m) => `একটি বার্তায় সর্বোচ্চ ${m}টি ছবি পাঠাতে পারবেন।`,
    type: "এই ফাইলটি এমন ছবি নয় যা আমরা নিতে পারি। JPEG, PNG বা WebP পাঠান।", size: "এই ছবিটি 8 MB-এর বেশি। ছোট একটি বেছে নিন।",
    heic: "এই ব্রাউজার ছবিটি খুলতে পারছে না। JPEG বা PNG হিসেবে সেভ করে আবার চেষ্টা করুন।", network: "আপলোড থেমে গেছে। সংযোগ দেখে আবার চেষ্টা করুন।",
    wait: "ছবিগুলো আপলোড শেষ হওয়া পর্যন্ত অপেক্ষা করুন।", drop: "যোগ করতে ছবি এখানে ছাড়ুন", added: (n) => `${n}টি ছবি যোগ হয়েছে`,
    alt: (i, n) => `আপনার পাঠানো ছবি, ${n}টির মধ্যে ${i}`, pending: (i, n) => `ছবি ${i}, মোট ${n}`,
    close: "ছবি বন্ধ করুন", prev: "আগের ছবি", next: "পরের ছবি", broken: "এই ছবিটি লোড হয়নি।",
    ack: () => "ধন্যবাদ, ছবি পেয়েছি। আমি নিজে ছবি দেখতে পারি না, তাই কয়েকটি কথায় বলুন কী সমস্যা, অথবা একজন মানুষের সাথে কথা বলুন। সাপোর্ট বিশেষজ্ঞ এই চ্যাটে ছবিটি দেখতে পাবেন।",
  },
};
export const photoT = (l: Lang): PhotoT => ({ ...PHOTO_T.en, ...(PHOTO_T[l] ?? {}) }) as PhotoT;
