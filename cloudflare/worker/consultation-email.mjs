// Opaque-link email helper for the consultation handoff.
//
// STRICT ZERO-PHI: this module only ever composes a message from a recipient address, a validated
// https link, an opaque case code, an optional pharmacy display name and a locale. It has no
// parameter that can carry a patient name, RAMQ, date of birth, phone, symptoms, medications,
// answers, notes or any other clinical detail, and nothing clinical can reach this function through
// an accidental spread. The email therefore never becomes a second copy of the dossier.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const LINK = /^https?:\/\//;
const FALLBACK_FROM = 'Pharmasoins <noreply@pharmasoins.ca>';
const RECEIPT_FROM = 'Pharmasoins <suivi@pharmasoins.ca>';
const CONTACT_FROM = 'Pharmasoins <contact@pharmasoins.ca>';
const ENDPOINT = 'https://api.resend.com/emails';

const COPY = {
  fr: {
    brandSub: 'Pharmacie · Québec',
    caseBadgePrefix: 'Dossier',
    greeting: 'Bonjour,',
    receipt: {
      subject: (code) => `Votre lien sécurisé Pharmasoins — ${code}`,
      title: 'Votre formulaire de consultation est prêt',
      lead: (code) => `Votre demande de consultation ${code} est enregistrée.`,
      action: 'Ouvrez votre page sécurisée ci-dessous pour retrouver votre code QR, le statut de votre demande, le résumé de l’intervention et vos suivis :',
      cta: 'Ouvrir mon formulaire →',
    },
    summary: {
      subject: (code) => `Votre résumé de consultation Pharmasoins — ${code}`,
      title: 'Votre résumé de consultation est prêt',
      lead: (code) => `Le résumé de votre consultation ${code} est disponible.`,
      action: 'Ouvrez votre page sécurisée ci-dessous pour consulter l’état de votre demande, le résumé de l’intervention et vos suivis :',
      cta: 'Ouvrir mon résumé →',
    },
    pharmacy: (name) => `Pharmacie : ${name}`,
    previewHeader: 'Aperçu · Page de consultation sécurisée',
    previewDomain: 'pharmasoins.ca/remise',
    previewLock: 'Chiffré · Aucun renseignement clinique ici',
    previewQrCaption: 'Code QR & accès chiffré',
    previewSteps: ['Formulaire préparé', 'Présentation en pharmacie', 'Évaluation pharmacien', 'Résumé & suivis'],
    previewDone: 'Fait',
    previewActive: 'Prochaine étape',
    previewPending: 'À venir',
    fallbackLabel: 'Lien direct si le bouton ne s’ouvre pas :',
    safety: 'Pour une urgence, composez le 911. Pour un avis infirmier, appelez Info-Santé 811, option 1.',
    privacy: 'Ce courriel ne contient aucun renseignement clinique. Si vous n’êtes pas à l’origine de cette demande, ignorez ce message.',
  },
  en: {
    brandSub: 'Pharmacy · Quebec',
    caseBadgePrefix: 'Request',
    greeting: 'Hello,',
    receipt: {
      subject: (code) => `Your secure Pharmasoins link — ${code}`,
      title: 'Your consultation form is ready',
      lead: (code) => `Your consultation request ${code} has been recorded.`,
      action: 'Open your secure page below to view your QR code, your request status, the intervention summary and your follow-ups:',
      cta: 'Open my form →',
    },
    summary: {
      subject: (code) => `Your Pharmasoins consultation summary — ${code}`,
      title: 'Your consultation summary is ready',
      lead: (code) => `The summary of your consultation ${code} is available.`,
      action: 'Open your secure page below to view your request status, the intervention summary and your follow-ups:',
      cta: 'Open my summary →',
    },
    pharmacy: (name) => `Pharmacy: ${name}`,
    previewHeader: 'Preview · Secure consultation page',
    previewDomain: 'pharmasoins.ca/remise',
    previewLock: 'Encrypted · No clinical data here',
    previewQrCaption: 'QR code & encrypted access',
    previewSteps: ['Form prepared', 'Present at pharmacy', 'Pharmacist assessment', 'Summary & follow-ups'],
    previewDone: 'Done',
    previewActive: 'Next step',
    previewPending: 'Upcoming',
    fallbackLabel: 'Direct link if the button does not open:',
    safety: 'For an emergency, call 911. For nurse advice, call Info-Santé 811, option 1.',
    privacy: 'This email contains no clinical information. If you did not make this request, ignore this message.',
  },
  vi: {
    brandSub: 'Nhà thuốc · Québec',
    caseBadgePrefix: 'Hồ sơ',
    greeting: 'Xin chào,',
    receipt: {
      subject: (code) => `Liên kết bảo mật Pharmasoins của bạn — ${code}`,
      title: 'Biểu mẫu tư vấn của bạn đã sẵn sàng',
      lead: (code) => `Yêu cầu tư vấn ${code} của bạn đã được ghi nhận.`,
      action: 'Mở trang bảo mật bên dưới để xem mã QR, trạng thái yêu cầu, tóm tắt xử trí và lịch theo dõi của bạn:',
      cta: 'Mở biểu mẫu của tôi →',
    },
    summary: {
      subject: (code) => `Tóm tắt buổi tư vấn Pharmasoins — ${code}`,
      title: 'Tóm tắt buổi tư vấn đã sẵn sàng',
      lead: (code) => `Tóm tắt cho buổi tư vấn ${code} của bạn đã có sẵn.`,
      action: 'Mở trang bảo mật bên dưới để xem trạng thái yêu cầu, tóm tắt xử trí và lịch theo dõi của bạn:',
      cta: 'Mở tóm tắt của tôi →',
    },
    pharmacy: (name) => `Nhà thuốc: ${name}`,
    previewHeader: 'Xem trước · Trang tư vấn bảo mật',
    previewDomain: 'pharmasoins.ca/remise',
    previewLock: 'Đã mã hóa · Không chứa dữ liệu y tế',
    previewQrCaption: 'Mã QR & truy cập mã hóa',
    previewSteps: ['Đã chuẩn bị biểu mẫu', 'Xuất trình tại nhà thuốc', 'Dược sĩ đánh giá', 'Tóm tắt & theo dõi'],
    previewDone: 'Xong',
    previewActive: 'Bước tiếp theo',
    previewPending: 'Sắp tới',
    fallbackLabel: 'Liên kết trực tiếp nếu nút không mở được:',
    safety: 'Khẩn cấp: gọi 911. Tư vấn điều dưỡng: gọi Info-Santé 811, lựa chọn 1.',
    privacy: 'Email này không chứa bất kỳ thông tin lâm sàng nào. Nếu bạn không gửi yêu cầu này, hãy bỏ qua thư.',
  },
  es: {
    brandSub: 'Farmacia · Québec',
    caseBadgePrefix: 'Solicitud',
    greeting: 'Hola,',
    receipt: {
      subject: (code) => `Su enlace seguro de Pharmasoins — ${code}`,
      title: 'Su formulario de consulta está listo',
      lead: (code) => `Su solicitud de consulta ${code} ha sido registrada.`,
      action: 'Abra su página segura a continuación para ver su código QR, el estado de su solicitud, el resumen de la intervención y sus seguimientos:',
      cta: 'Abrir mi formulario →',
    },
    summary: {
      subject: (code) => `Su resumen de consulta Pharmasoins — ${code}`,
      title: 'Su resumen de consulta está disponible',
      lead: (code) => `El resumen de su consulta ${code} ya está disponible.`,
      action: 'Abra su página segura a continuación para consultar el estado de su solicitud, el resumen de la intervención y sus seguimientos:',
      cta: 'Abrir mi resumen →',
    },
    pharmacy: (name) => `Farmacia: ${name}`,
    previewHeader: 'Vista previa · Página segura de consulta',
    previewDomain: 'pharmasoins.ca/remise',
    previewLock: 'Cifrado · Sin datos clínicos aquí',
    previewQrCaption: 'Código QR y acceso cifrado',
    previewSteps: ['Formulario preparado', 'Presentar en farmacia', 'Evaluación farmacéutica', 'Resumen y seguimiento'],
    previewDone: 'Listo',
    previewActive: 'Siguiente paso',
    previewPending: 'Pendiente',
    fallbackLabel: 'Enlace directo si el botón no se abre:',
    safety: 'En caso de emergencia, llame al 911. Para orientación de enfermería, llame al 811, opción 1.',
    privacy: 'Este correo no contiene información clínica. Si usted no hizo esta solicitud, ignore este mensaje.',
  },
  el: {
    brandSub: 'Φαρμακείο · Κεμπέκ',
    caseBadgePrefix: 'Αίτημα',
    greeting: 'Γεια σας,',
    receipt: {
      subject: (code) => `Ο ασφαλής σύνδεσμός σας Pharmasoins — ${code}`,
      title: 'Η φόρμα συμβουλευτικής σας είναι έτοιμη',
      lead: (code) => `Το αίτημα συμβουλευτικής σας ${code} καταχωρίστηκε.`,
      action: 'Ανοίξτε την ασφαλή σελίδα παρακάτω για να δείτε τον κωδικό QR, την κατάσταση του αιτήματος, τη σύνοψη και τις επανεξετάσεις σας:',
      cta: 'Άνοιγμα της φόρμας μου →',
    },
    summary: {
      subject: (code) => `Η σύνοψη συμβουλευτικής Pharmasoins — ${code}`,
      title: 'Η σύνοψη συμβουλευτικής σας είναι διαθέσιμη',
      lead: (code) => `Η σύνοψη της συμβουλευτικής σας ${code} είναι διαθέσιμη.`,
      action: 'Ανοίξτε την ασφαλή σελίδα παρακάτω για να δείτε την κατάσταση του αιτήματος, τη σύνοψη και τις επανεξετάσεις σας:',
      cta: 'Άνοιγμα της σύνοψής μου →',
    },
    pharmacy: (name) => `Φαρμακείο: ${name}`,
    previewHeader: 'Προεπισκόπηση · Ασφαλής σελίδα συμβουλευτικής',
    previewDomain: 'pharmasoins.ca/remise',
    previewLock: 'Κρυπτογραφημένο · Χωρίς κλινικά δεδομένα εδώ',
    previewQrCaption: 'Κωδικός QR & ασφαλής πρόσβαση',
    previewSteps: ['Φόρμα έτοιμη', 'Παρουσίαση στο φαρμακείο', 'Αξιολόγηση φαρμακοποιού', 'Σύνοψη & παρακολούθηση'],
    previewDone: 'Ολοκληρώθηκε',
    previewActive: 'Επόμενο βήμα',
    previewPending: 'Αναμονή',
    fallbackLabel: 'Άμεσος σύνδεσμος αν δεν ανοίξει το κουμπί:',
    safety: 'Για επείγον περιστατικό καλέστε το 911. Για νοσηλευτική συμβουλή καλέστε το 811, επιλογή 1.',
    privacy: 'Αυτό το email δεν περιέχει καμία κλινική πληροφορία. Αν δεν υποβάλατε αυτό το αίτημα, αγνοήστε το μήνυμα.',
  },
  it: {
    brandSub: 'Farmacia · Québec',
    caseBadgePrefix: 'Richiesta',
    greeting: 'Buongiorno,',
    receipt: {
      subject: (code) => `Il suo link sicuro Pharmasoins — ${code}`,
      title: 'Il suo modulo di consulenza è pronto',
      lead: (code) => `La sua richiesta di consulenza ${code} è stata registrata.`,
      action: 'Apra la pagina sicura qui sotto per visualizzare il codice QR, lo stato della richiesta, il riepilogo dell’intervento e i follow-up:',
      cta: 'Apri il mio modulo →',
    },
    summary: {
      subject: (code) => `Il riepilogo della consulenza Pharmasoins — ${code}`,
      title: 'Il riepilogo della consulenza è pronto',
      lead: (code) => `Il riepilogo della sua consulenza ${code} è disponibile.`,
      action: 'Apra la pagina sicura qui sotto per visualizzare lo stato della richiesta, il riepilogo dell’intervento e i follow-up:',
      cta: 'Apri il mio riepilogo →',
    },
    pharmacy: (name) => `Farmacia: ${name}`,
    previewHeader: 'Anteprima · Pagina sicura di consulenza',
    previewDomain: 'pharmasoins.ca/remise',
    previewLock: 'Cifrato · Nessun dato clinico qui',
    previewQrCaption: 'Codice QR e accesso cifrato',
    previewSteps: ['Modulo preparato', 'Presentazione in farmacia', 'Valutazione farmacista', 'Riepilogo e follow-up'],
    previewDone: 'Fatto',
    previewActive: 'Prossimo passo',
    previewPending: 'In attesa',
    fallbackLabel: 'Link diretto se il pulsante non si apre:',
    safety: 'In caso di emergenza chiami il 911. Per consulenza infermieristica chiami l’811, opzione 1.',
    privacy: 'Questa email non contiene dati clinici. Se non ha effettuato questa richiesta, ignori questo messaggio.',
  },
  'zh-Hans': {
    brandSub: '药房 · 魁北克',
    caseBadgePrefix: '档案编号',
    greeting: '您好：',
    receipt: {
      subject: (code) => `您的 Pharmasoins 安全链接 — ${code}`,
      title: '您的咨询表单已准备好',
      lead: (code) => `您的咨询请求 ${code} 已保存。`,
      action: '请打开下方安全页面查看您的二维码、请求进度、药剂师评估摘要及随访安排：',
      cta: '打开我的表单 →',
    },
    summary: {
      subject: (code) => `您的 Pharmasoins 咨询摘要 — ${code}`,
      title: '您的咨询摘要已就绪',
      lead: (code) => `您的咨询 ${code} 摘要已可查看。`,
      action: '请打开下方安全页面查看您的请求进度、药剂师评估摘要及随访安排：',
      cta: '打开我的摘要 →',
    },
    pharmacy: (name) => `药房：${name}`,
    previewHeader: '页面预览 · 加密咨询与进度页',
    previewDomain: 'pharmasoins.ca/remise',
    previewLock: '已加密 · 此邮件不含临床隐私信息',
    previewQrCaption: '二维码与加密访问',
    previewSteps: ['表单已准备', '到店出示代码', '药剂师评估', '摘要与随访'],
    previewDone: '已完成',
    previewActive: '下一步',
    previewPending: '待进行',
    fallbackLabel: '如果按钮无法打开，请使用直接链接：',
    safety: '如遇紧急情况，请拨打 911。非紧急护理咨询请拨打 Info-Santé 811，按 1。',
    privacy: '本电子邮件不包含任何临床或健康隐私信息。若非本人操作，请忽略此邮件。',
  },
  'zh-Hant': {
    brandSub: '藥局 · 魁北克',
    caseBadgePrefix: '檔案編號',
    greeting: '您好：',
    receipt: {
      subject: (code) => `您的 Pharmasoins 安全連結 — ${code}`,
      title: '您的諮詢表單已準備就緒',
      lead: (code) => `您的諮詢請求 ${code} 已儲存。`,
      action: '請開啟下方安全頁面查看您的 QR 碼、請求進度、藥師評估摘要與追蹤安排：',
      cta: '開啟我的表單 →',
    },
    summary: {
      subject: (code) => `您的 Pharmasoins 諮詢摘要 — ${code}`,
      title: '您的諮詢摘要已就緒',
      lead: (code) => `您的諮詢 ${code} 摘要已可查看。`,
      action: '請開啟下方安全頁面查看您的請求進度、藥師評估摘要與追蹤安排：',
      cta: '開啟我的摘要 →',
    },
    pharmacy: (name) => `藥局：${name}`,
    previewHeader: '頁面預覽 · 加密諮詢與進度頁',
    previewDomain: 'pharmasoins.ca/remise',
    previewLock: '已加密 · 本信件不含臨床隱私資料',
    previewQrCaption: 'QR 碼與加密存取',
    previewSteps: ['表單已準備', '到店出示代碼', '藥師評估', '摘要與追蹤'],
    previewDone: '已完成',
    previewActive: '下一步',
    previewPending: '待進行',
    fallbackLabel: '若按鈕無法開啟，請使用直接連結：',
    safety: '如遇緊急情況，請撥打 911。非緊急護理諮詢請撥打 Info-Santé 811，按 1。',
    privacy: '此電子郵件不包含任何臨床或健康隱私資訊。若非本人操作，請忽略此郵件。',
  },
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

export function emailConfigured(env) {
  return typeof env?.RESEND_API_KEY === 'string' && env.RESEND_API_KEY.trim().length >= 10;
}

export function emailFrom(env) {
  if (typeof env?.RESEND_FROM === 'string' && env.RESEND_FROM.trim()) return env.RESEND_FROM.trim();
  if (typeof env?.RESEND_RECEIPT_FROM === 'string' && env.RESEND_RECEIPT_FROM.trim()) return env.RESEND_RECEIPT_FROM.trim();
  return FALLBACK_FROM;
}

export function receiptEmailFrom(env) {
  if (typeof env?.RESEND_RECEIPT_FROM === 'string' && env.RESEND_RECEIPT_FROM.trim()) {
    return env.RESEND_RECEIPT_FROM.trim();
  }
  return typeof env?.RESEND_FROM === 'string' && env.RESEND_FROM.trim() ? env.RESEND_FROM.trim() : RECEIPT_FROM;
}

export function contactEmailFrom(env) {
  return typeof env?.RESEND_CONTACT_FROM === 'string' && env.RESEND_CONTACT_FROM.trim()
    ? env.RESEND_CONTACT_FROM.trim() : CONTACT_FROM;
}

function renderMiniQrGraphic() {
  const cell = (filled) => `<td style="width:8px;height:8px;padding:0;background:${filled ? '#086b65' : '#e6eef3'};border-radius:1px"></td>`;
  const grid = [
    [1, 1, 1, 0, 1, 0, 1, 1, 1],
    [1, 0, 1, 0, 0, 1, 1, 0, 1],
    [1, 1, 1, 0, 1, 0, 1, 1, 1],
    [0, 0, 0, 1, 0, 1, 0, 0, 0],
    [1, 0, 1, 0, 1, 0, 1, 1, 0],
    [0, 0, 0, 1, 1, 0, 0, 1, 0],
    [1, 1, 1, 0, 0, 1, 1, 0, 1],
    [1, 0, 1, 0, 1, 0, 0, 1, 0],
    [1, 1, 1, 0, 1, 1, 1, 0, 1],
  ];
  return '<table role="presentation" cellpadding="0" cellspacing="2" style="margin:0 auto;background:#ffffff;padding:8px;border-radius:8px;border:1px solid #d5e2ea">'
    + grid.map((row) => `<tr>${row.map(cell).join('')}</tr>`).join('')
    + '</table>';
}

function renderPreviewStepsHtml(copy, isSummary) {
  const states = isSummary
    ? ['done', 'done', 'done', 'active']
    : ['done', 'active', 'pending', 'pending'];
  return (copy.previewSteps || []).map((label, idx) => {
    const stepState = states[idx] || 'pending';
    const dotBg = stepState === 'done' ? '#086b65' : (stepState === 'active' ? '#e6f4f3' : '#edf2f7');
    const dotBorder = stepState === 'done' ? '#086b65' : (stepState === 'active' ? '#086b65' : '#cbd5e1');
    const dotColor = stepState === 'done' ? '#ffffff' : (stepState === 'active' ? '#086b65' : '#64748b');
    const dotSymbol = stepState === 'done' ? '&#10003;' : (stepState === 'active' ? '&#9679;' : String(idx + 1));
    const subText = stepState === 'done' ? copy.previewDone : (stepState === 'active' ? copy.previewActive : copy.previewPending);
    const labelColor = stepState === 'pending' ? '#5a6b74' : '#12212b';
    return '<tr>'
      + '<td style="padding:5px 0;vertical-align:top;width:28px">'
      + `<span style="display:inline-block;width:20px;height:20px;line-height:20px;text-align:center;border-radius:999px;font-size:11px;font-weight:700;background:${dotBg};border:1px solid ${dotBorder};color:${dotColor}">${dotSymbol}</span>`
      + '</td>'
      + '<td style="padding:4px 0 6px 8px;vertical-align:top">'
      + `<div style="font-size:13px;font-weight:600;color:${labelColor};line-height:1.35">${escapeHtml(label)}</div>`
      + `<div style="font-size:11px;color:#5a6b74;line-height:1.25">${escapeHtml(subText)}</div>`
      + '</td>'
      + '</tr>';
  }).join('');
}

function compose({ kind, url, caseCode, pharmacyName, locale }) {
  const copy = COPY[locale] ?? COPY.fr;
  const isSummary = kind === 'summary';
  const chosen = isSummary ? copy.summary : copy.receipt;
  const subject = chosen.subject(caseCode);
  const safeUrl = escapeHtml(url);
  const safeCode = escapeHtml(caseCode);
  const lines = [
    copy.greeting,
    '',
    chosen.lead(caseCode),
    ...(pharmacyName ? [copy.pharmacy(pharmacyName)] : []),
    chosen.action,
    url,
    '',
    copy.safety,
    copy.privacy,
  ];
  const text = lines.join('\n');
  const html = [
    '<!doctype html><html><body style="margin:0;padding:0;background:#f4f7fa;color:#12212b;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#f4f7fa;padding:24px 12px">',
    '<tr><td align="center">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;background:#ffffff;border:1px solid #d9e4ec;border-radius:16px;overflow:hidden">',
    // Header bar
    '<tr><td style="background:#086b65;padding:18px 24px">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>',
    '<td style="vertical-align:middle">',
    '<span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:8px;background:rgba(255,255,255,0.18);color:#ffffff;font-weight:800;font-size:18px;vertical-align:middle;margin-right:10px">+</span>',
    '<span style="display:inline-block;vertical-align:middle">',
    '<span style="display:block;color:#ffffff;font-size:17px;font-weight:700;line-height:1.2">Pharmasoins</span>',
    `<span style="display:block;color:#d6efec;font-size:12px;line-height:1.25">${escapeHtml(copy.brandSub)}</span>`,
    '</span>',
    '</td>',
    '<td align="right" style="vertical-align:middle">',
    `<span style="display:inline-block;padding:5px 10px;border-radius:999px;background:rgba(255,255,255,0.16);border:1px solid rgba(255,255,255,0.3);color:#ffffff;font-size:12px;font-weight:700;letter-spacing:0.03em">${escapeHtml(copy.caseBadgePrefix)} · ${safeCode}</span>`,
    '</td>',
    '</tr></table>',
    '</td></tr>',
    // Intro copy
    '<tr><td style="padding:24px 24px 12px">',
    `<p style="margin:0 0 8px;font-size:15px;color:#3e5260">${escapeHtml(copy.greeting)}</p>`,
    `<h1 style="margin:0 0 8px;font-size:21px;line-height:1.28;color:#0e2534;font-weight:700">${escapeHtml(chosen.title)}</h1>`,
    `<p style="margin:0 0 10px;font-size:15px;line-height:1.5;color:#273c4a">${escapeHtml(chosen.lead(caseCode))}</p>`,
    ...(pharmacyName
      ? [`<p style="margin:0 0 12px"><span style="display:inline-block;padding:6px 12px;border-radius:8px;background:#eef6f6;border:1px solid #cce3e1;color:#086b65;font-size:13px;font-weight:600">${escapeHtml(copy.pharmacy(pharmacyName))}</span></p>`]
      : []),
    `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#3e5260">${escapeHtml(chosen.action)}</p>`,
    '</td></tr>',
    // Visual Zero-PHI Consultation Page Preview Card
    '<tr><td style="padding:0 24px 20px">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#f8fbfd;border:1px solid #d5e2ea;border-radius:12px;overflow:hidden">',
    '<tr><td style="padding:10px 14px;background:#eef4f8;border-bottom:1px solid #d5e2ea">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>',
    `<td style="font-size:12px;font-weight:700;color:#12212b">${escapeHtml(copy.previewHeader)}</td>`,
    `<td align="right" style="font-size:11px;font-weight:600;color:#086b65">${escapeHtml(copy.previewLock)}</td>`,
    '</tr></table>',
    '</td></tr>',
    '<tr><td style="padding:16px 14px">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>',
    // Left column: secure QR & encrypted summary placeholder
    '<td width="44%" style="vertical-align:top;padding:10px;background:#ffffff;border:1px solid #dce6ee;border-radius:10px;text-align:center">',
    renderMiniQrGraphic(),
    `<div style="margin-top:8px;font-size:12px;font-weight:700;color:#12212b">${escapeHtml(copy.previewQrCaption)}</div>`,
    `<div style="margin-top:3px;font-size:11px;color:#5a6b74">${escapeHtml(copy.previewDomain)}</div>`,
    '<div style="margin:10px auto 0;max-width:120px">',
    '<div style="height:6px;border-radius:3px;background:#dce6ee;margin-bottom:5px"></div>',
    '<div style="height:6px;width:78%;margin:0 auto 5px;border-radius:3px;background:#e4edf3"></div>',
    '<div style="height:6px;width:60%;margin:0 auto;border-radius:3px;background:#edf3f7"></div>',
    '</div>',
    '</td>',
    '<td width="4%" style="font-size:0;line-height:0">&nbsp;</td>',
    // Right column: 4-step consultation tracker preview
    '<td width="52%" style="vertical-align:top;padding:6px 4px 6px 6px">',
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%">${renderPreviewStepsHtml(copy, isSummary)}</table>`,
    '</td>',
    '</tr></table>',
    '</td></tr>',
    '</table>',
    '</td></tr>',
    // Primary CTA Button
    '<tr><td align="center" style="padding:4px 24px 20px">',
    `<a href="${safeUrl}" style="display:inline-block;padding:14px 28px;background:#086b65;color:#ffffff;font-size:16px;font-weight:700;line-height:1.25;text-decoration:none;border-radius:10px">${escapeHtml(chosen.cta)}</a>`,
    '</td></tr>',
    // Direct URL fallback
    '<tr><td style="padding:0 24px 18px">',
    '<div style="padding:12px 14px;background:#f4f7fa;border:1px solid #e1e9f0;border-radius:8px">',
    `<div style="font-size:12px;color:#5a6b74;margin-bottom:4px">${escapeHtml(copy.fallbackLabel)}</div>`,
    `<div style="font-size:12px;word-break:break-all"><a href="${safeUrl}" style="color:#086b65;text-decoration:underline">${safeUrl}</a></div>`,
    '</div>',
    '</td></tr>',
    // 911 / 811 safety banner + Zero-PHI footer
    '<tr><td style="padding:14px 24px 22px;border-top:1px solid #e6edf3;background:#fbfcfd">',
    `<p style="margin:0 0 8px;padding:10px 12px;border-radius:8px;background:#fff8eb;border:1px solid #ecd49a;color:#573e09;font-size:13px;line-height:1.45">${escapeHtml(copy.safety)}</p>`,
    `<p style="margin:0;color:#5a6b74;font-size:12px;line-height:1.45">${escapeHtml(copy.privacy)}</p>`,
    '</td></tr>',
    '</table>',
    '</td></tr></table>',
    '</body></html>',
  ].join('');
  return { subject, text, html };
}

/**
 * Send one opaque-link email. Returns a discriminated result and never throws on a provider failure.
 * Accepts only { to, kind, url, caseCode, pharmacyName, locale } — anything else is ignored.
 */
export async function sendOpaqueLinkEmail(env, {
  to, kind = 'receipt', url, caseCode, pharmacyName = null, locale = 'fr',
} = {}, fetchImpl = fetch) {
  if (typeof to !== 'string' || !EMAIL.test(to.trim())) return { ok: false, code: 'email-invalid' };
  if (typeof url !== 'string' || !LINK.test(url)) return { ok: false, code: 'email-invalid' };
  const code = String(caseCode ?? '').trim().slice(0, 64);
  if (!code) return { ok: false, code: 'email-invalid' };
  const recipient = to.trim();
  const rawPharmacy = typeof pharmacyName === 'string'
    ? pharmacyName.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  const pharmacy = rawPharmacy || null;
  const { subject, text, html } = compose({ kind, url, caseCode: code, pharmacyName: pharmacy, locale });

  if (!emailConfigured(env)) {
    if (env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures') {
      return { ok: true, simulated: true, to: recipient, from: receiptEmailFrom(env), subject, url, caseCode: code };
    }
    return { ok: false, code: 'email-unavailable' };
  }

  let payload = null;
  try {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.RESEND_API_KEY.trim(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from: receiptEmailFrom(env), to: [recipient], subject, text, html }),
    });
    if (!res?.ok) return { ok: false, code: 'email-failed' };
    try { payload = await res.json(); } catch { payload = null; }
  } catch {
    return { ok: false, code: 'email-failed' };
  }
  return { ok: true, simulated: false, id: payload?.id ?? null };
}

const RESET_COPY = {
  fr: {
    subject: 'Réinitialisation de votre mot de passe — Pharmasoins',
    greeting: 'Bonjour,',
    lead: (name) => name
      ? `Une réinitialisation de mot de passe a été demandée pour le compte pharmacie ${name}.`
      : 'Une réinitialisation de mot de passe a été demandée pour votre compte pharmacie Pharmasoins.',
    action: 'Utilisez le lien ci-dessous dans les 30 prochaines minutes pour choisir un nouveau mot de passe :',
    ignore: 'Si vous n’êtes pas à l’origine de cette demande, vous pouvez ignorer ce courriel : votre mot de passe actuel reste inchangé.',
  },
  en: {
    subject: 'Reset your Pharmasoins password',
    greeting: 'Hello,',
    lead: (name) => name
      ? `A password reset was requested for pharmacy account ${name}.`
      : 'A password reset was requested for your Pharmasoins pharmacy account.',
    action: 'Open the link below within the next 30 minutes to choose a new password:',
    ignore: 'If you did not request this reset, you may ignore this email and your current password will stay unchanged.',
  },
};

export async function sendPasswordResetEmail(env, {
  to, url, pharmacyName = null, locale = 'fr',
} = {}, fetchImpl = fetch) {
  if (typeof to !== 'string' || !EMAIL.test(to.trim())) return { ok: false, code: 'email-invalid' };
  if (typeof url !== 'string' || !LINK.test(url)) return { ok: false, code: 'email-invalid' };
  const recipient = to.trim();
  const rawPharmacy = typeof pharmacyName === 'string'
    ? pharmacyName.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  const pharmacy = rawPharmacy || null;
  const copy = RESET_COPY[locale === 'en' ? 'en' : 'fr'];
  const subject = copy.subject;
  const text = [copy.greeting, '', copy.lead(pharmacy), copy.action, url, '', copy.ignore].join('\n');
  const html = [
    '<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5;color:#12212b;max-width:560px">',
    `<p>${escapeHtml(copy.greeting)}</p>`,
    `<p>${escapeHtml(copy.lead(pharmacy))}</p>`,
    `<p>${escapeHtml(copy.action)}</p>`,
    `<p><a href="${escapeHtml(url)}" style="color:#0b6e6e">Réinitialiser le mot de passe / Reset password</a></p>`,
    `<p style="color:#5a6b74;font-size:13px">${escapeHtml(copy.ignore)}</p>`,
    '</div>',
  ].join('');
  const from = contactEmailFrom(env);

  if (!emailConfigured(env)) {
    if (env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures') {
      return { ok: true, simulated: true, to: recipient, from, subject, url };
    }
    return { ok: false, code: 'email-unavailable' };
  }

  let payload = null;
  try {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.RESEND_API_KEY.trim(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from, to: [recipient], subject, text, html }),
    });
    if (!res?.ok) return { ok: false, code: 'email-failed' };
    try { payload = await res.json(); } catch { payload = null; }
  } catch {
    return { ok: false, code: 'email-failed' };
  }
  return { ok: true, simulated: false, id: payload?.id ?? null };
}

const SIGNUP_CONFIRM_COPY = {
  fr: {
    subject: 'Confirmez votre compte pharmacie — Pharmasoins',
    greeting: 'Bonjour,',
    lead: (name) => name
      ? `Activez votre espace pharmacie Pharmasoins pour ${name} en confirmant votre adresse courriel :`
      : 'Activez votre espace pharmacie Pharmasoins en confirmant votre adresse courriel :',
    cta: 'Confirmer mon courriel et ouvrir le tableau de bord',
    ignore: 'Ce lien est valide 24 heures. Si vous n’avez pas demandé d’inscription, ignorez ce message.',
  },
  en: {
    subject: 'Confirm your Pharmasoins pharmacy account',
    greeting: 'Hello,',
    lead: (name) => name
      ? `Activate your Pharmasoins workspace for ${name} by confirming your email address:`
      : 'Activate your Pharmasoins workspace by confirming your email address:',
    cta: 'Confirm email and open dashboard',
    ignore: 'This link expires in 24 hours. If you did not sign up, ignore this message.',
  },
};

export async function sendSignupConfirmationEmail(env, {
  to, url, pharmacyName = null, locale = 'fr',
} = {}, fetchImpl = fetch) {
  if (typeof to !== 'string' || !EMAIL.test(to.trim())) return { ok: false, code: 'email-invalid' };
  if (typeof url !== 'string' || !LINK.test(url)) return { ok: false, code: 'email-invalid' };
  const recipient = to.trim();
  const rawPharmacy = typeof pharmacyName === 'string'
    ? pharmacyName.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  const pharmacy = rawPharmacy || null;
  const copy = SIGNUP_CONFIRM_COPY[locale === 'en' ? 'en' : 'fr'];
  const subject = copy.subject;
  const text = [copy.greeting, '', copy.lead(pharmacy), url, '', copy.ignore].join('\n');
  const html = [
    '<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5;color:#12212b;max-width:560px">',
    `<p>${escapeHtml(copy.greeting)}</p>`,
    `<p>${escapeHtml(copy.lead(pharmacy))}</p>`,
    `<p><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 16px;background:#0b6e6e;color:#fff;text-decoration:none;border-radius:6px">${escapeHtml(copy.cta)}</a></p>`,
    `<p style="color:#5a6b74;font-size:13px">${escapeHtml(copy.ignore)}</p>`,
    '</div>',
  ].join('');
  const from = contactEmailFrom(env);

  if (!emailConfigured(env)) {
    if (env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures') {
      return { ok: true, simulated: true, to: recipient, from, subject, url };
    }
    return { ok: false, code: 'email-unavailable' };
  }

  let payload = null;
  try {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.RESEND_API_KEY.trim(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from, to: [recipient], subject, text, html }),
    });
    if (!res?.ok) return { ok: false, code: 'email-failed' };
    try { payload = await res.json(); } catch { payload = null; }
  } catch {
    return { ok: false, code: 'email-failed' };
  }
  return { ok: true, simulated: false, id: payload?.id ?? null };
}

const DIRECT_LINK_COPY = {
  fr: {
    brandSub: 'Pharmacie · Québec',
    badge: 'Formulaire sécurisé',
    subject: (name) => (name ? `Votre formulaire de consultation — ${name}` : 'Votre formulaire de consultation — Pharmasoins'),
    greeting: 'Bonjour,',
    title: 'Votre formulaire de consultation est prêt',
    pharmacy: (name) => `Pharmacie : ${name}`,
    lead: (name) => (name
      ? `La pharmacie ${name} vous invite à remplir votre demande de consultation sécurisée avant votre visite :`
      : 'Veuillez remplir votre demande de consultation sécurisée Pharmasoins avant votre visite :'),
    cta: 'Remplir le formulaire sécurisé',
    fallbackLabel: 'Lien direct si le bouton ne s’ouvre pas :',
    safetyBadge: 'Urgence 911 · Info-Santé 811',
    safety: 'Pour une urgence, composez le 911. Pour un avis infirmier, appelez Info-Santé 811, option 1.',
    privacy: 'Ce courriel ne contient aucun renseignement clinique. Si vous n’êtes pas à l’origine de cette demande, ignorez ce message.',
  },
  en: {
    brandSub: 'Pharmacy · Quebec',
    badge: 'Secure form',
    subject: (name) => (name ? `Your consultation form — ${name}` : 'Your Pharmasoins consultation form'),
    greeting: 'Hello,',
    title: 'Your consultation form is ready',
    pharmacy: (name) => `Pharmacy: ${name}`,
    lead: (name) => (name
      ? `${name} invites you to complete your secure consultation request before your visit:`
      : 'Please complete your secure Pharmasoins consultation request before your visit:'),
    cta: 'Open secure consultation form',
    fallbackLabel: 'Direct link if the button does not open:',
    safetyBadge: 'Emergency 911 · Info-Santé 811',
    safety: 'For an emergency, call 911. For nurse advice, call Info-Santé 811, option 1.',
    privacy: 'This email contains no clinical information. If you did not request this link, ignore this message.',
  },
};

function composeDirectLinkHtml({ copy, cleanUrl, pharmacy }) {
  const safeUrl = escapeHtml(cleanUrl);
  return [
    '<!doctype html><html><body style="margin:0;padding:0;background:#f4f7fa;color:#12212b;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#f4f7fa;padding:24px 12px">',
    '<tr><td align="center">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;background:#ffffff;border:1px solid #d9e4ec;border-radius:16px;overflow:hidden">',
    '<tr><td style="background:#086b65;padding:18px 24px">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>',
    '<td style="vertical-align:middle">',
    '<span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:8px;background:rgba(255,255,255,0.18);color:#ffffff;font-weight:800;font-size:18px;vertical-align:middle;margin-right:10px">+</span>',
    '<span style="display:inline-block;vertical-align:middle">',
    '<span style="display:block;color:#ffffff;font-size:17px;font-weight:700;line-height:1.2">Pharmasoins</span>',
    `<span style="display:block;color:#d6efec;font-size:12px;line-height:1.25">${escapeHtml(copy.brandSub)}</span>`,
    '</span>',
    '</td>',
    '<td align="right" style="vertical-align:middle">',
    `<span style="display:inline-block;padding:5px 10px;border-radius:999px;background:rgba(255,255,255,0.16);border:1px solid rgba(255,255,255,0.3);color:#ffffff;font-size:12px;font-weight:700;letter-spacing:0.03em">${escapeHtml(copy.badge)}</span>`,
    '</td>',
    '</tr></table>',
    '</td></tr>',
    '<tr><td style="padding:24px 24px 12px">',
    `<p style="margin:0 0 8px;font-size:15px;color:#3e5260">${escapeHtml(copy.greeting)}</p>`,
    `<h1 style="margin:0 0 10px;font-size:21px;line-height:1.28;color:#0e2534;font-weight:700">${escapeHtml(copy.title)}</h1>`,
    ...(pharmacy
      ? [`<p style="margin:0 0 12px"><span style="display:inline-block;padding:6px 12px;border-radius:8px;background:#eef6f6;border:1px solid #cce3e1;color:#086b65;font-size:13px;font-weight:600">${escapeHtml(copy.pharmacy(pharmacy))}</span></p>`]
      : []),
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#273c4a">${escapeHtml(copy.lead(pharmacy))}</p>`,
    '</td></tr>',
    '<tr><td align="center" style="padding:4px 24px 20px">',
    `<a href="${safeUrl}" style="display:inline-block;padding:14px 28px;background:#086b65;color:#ffffff;font-size:16px;font-weight:700;line-height:1.25;text-decoration:none;border-radius:10px">${escapeHtml(copy.cta)} &rarr;</a>`,
    '</td></tr>',
    '<tr><td style="padding:0 24px 18px">',
    '<div style="padding:12px 14px;background:#f4f7fa;border:1px solid #e1e9f0;border-radius:8px">',
    `<div style="font-size:12px;color:#5a6b74;margin-bottom:4px">${escapeHtml(copy.fallbackLabel)}</div>`,
    `<div style="font-size:12px;word-break:break-all"><a href="${safeUrl}" style="color:#086b65;text-decoration:underline">${safeUrl}</a></div>`,
    '</div>',
    '</td></tr>',
    '<tr><td style="padding:14px 24px 22px;border-top:1px solid #e6edf3;background:#fbfcfd">',
    '<div style="margin:0 0 8px;padding:10px 12px;border-radius:8px;background:#fff8eb;border:1px solid #ecd49a;color:#573e09;font-size:13px;line-height:1.45">',
    `<span style="display:inline-block;margin-bottom:4px;padding:2px 8px;border-radius:999px;background:#f6e3b4;color:#4e3606;font-size:11px;font-weight:700">${escapeHtml(copy.safetyBadge)}</span><br>`,
    `${escapeHtml(copy.safety)}`,
    '</div>',
    `<p style="margin:0;color:#5a6b74;font-size:12px;line-height:1.45">${escapeHtml(copy.privacy)}</p>`,
    '</td></tr>',
    '</table>',
    '</td></tr></table>',
    '</body></html>',
  ].join('');
}

/**
 * Send one zero-PHI direct intake link email via Resend.
 * Accepts only { to, url, pharmacyName, locale } — ignores all other properties.
 */
export async function sendDirectLinkEmail(env, {
  to, url, pharmacyName = null, locale = 'fr',
} = {}, fetchImpl = fetch) {
  if (typeof to !== 'string' || !EMAIL.test(to.trim())) return { ok: false, code: 'email-invalid' };
  if (typeof url !== 'string' || !LINK.test(url.trim())) return { ok: false, code: 'url-invalid' };
  const recipient = to.trim();
  const cleanUrl = url.trim();
  const rawPharmacy = typeof pharmacyName === 'string'
    ? pharmacyName.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  const pharmacy = rawPharmacy || null;
  const copy = DIRECT_LINK_COPY[locale === 'en' ? 'en' : 'fr'];
  const subject = copy.subject(pharmacy);
  const text = [
    copy.greeting,
    '',
    copy.lead(pharmacy),
    cleanUrl,
    '',
    copy.safety,
    copy.privacy,
  ].join('\n');
  const html = composeDirectLinkHtml({ copy, cleanUrl, pharmacy });
  const from = emailFrom(env);

  if (!emailConfigured(env)) {
    if (env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures') {
      return { ok: true, simulated: true, provider: 'resend', to: recipient, from, subject, url: cleanUrl };
    }
    return { ok: false, code: 'email-unavailable' };
  }

  let payload = null;
  try {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.RESEND_API_KEY.trim(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from, to: [recipient], subject, text, html }),
    });
    if (!res?.ok) return { ok: false, code: 'email-failed' };
    try { payload = await res.json(); } catch { payload = null; }
  } catch {
    return { ok: false, code: 'email-failed' };
  }
  return { ok: true, simulated: false, provider: 'resend', id: payload?.id ?? null };
}

const REMOTE_CODE_COPY = {
  fr: {
    brandSub: 'Pharmacie · Québec',
    badge: 'Accès à distance',
    subject: 'Code de vérification Pharmasoins — Accès à distance',
    title: 'Activez l’accès à distance',
    greeting: 'Bonjour,',
    pharmacy: (name) => `Pharmacie : ${name}`,
    lead: 'Entrez ce code à 6 chiffres dans Paramètres → Stockage pour activer la synchronisation chiffrée à distance de votre pharmacie :',
    expiry: 'Ce code expire dans 15 minutes.',
    privacy: 'Pharmasoins ne peut jamais lire vos dossiers ni connaître votre mot de passe. Si vous n’êtes pas à l’origine de cette demande, ignorez ce courriel.',
  },
  en: {
    brandSub: 'Pharmacy · Quebec',
    badge: 'Remote access',
    subject: 'Pharmasoins verification code — Remote access',
    title: 'Enable remote access',
    greeting: 'Hello,',
    pharmacy: (name) => `Pharmacy: ${name}`,
    lead: 'Enter this 6-digit code in Settings → Storage to enable end-to-end encrypted remote access for your pharmacy:',
    expiry: 'This code expires in 15 minutes.',
    privacy: 'Pharmasoins can never read your files or see your passphrase. If you did not request this code, ignore this email.',
  },
};

const REMOTE_LOGIN_CODE_COPY = {
  fr: {
    brandSub: 'Pharmacie · Québec',
    badge: 'Connexion à distance',
    subject: 'Code de connexion Pharmasoins — Accès à distance',
    title: 'Confirmez votre connexion à distance',
    greeting: 'Bonjour,',
    lead: 'Une connexion à l’accès à distance de votre pharmacie vient d’être demandée depuis un appareil ou navigateur non approuvé. Entrez ce code à 6 chiffres pour ouvrir la session :',
    expiry: 'Ce code expire dans 15 minutes.',
    privacy: 'Si vous n’êtes pas à l’origine de cette tentative, ne partagez jamais ce code et modifiez immédiatement votre mot de passe d’équipe depuis un poste de la pharmacie.',
  },
  en: {
    brandSub: 'Pharmacy · Quebec',
    badge: 'Remote sign-in',
    subject: 'Pharmasoins sign-in code — Remote access',
    title: 'Confirm your remote sign-in',
    greeting: 'Hello,',
    lead: 'A sign-in to your pharmacy remote access was requested from an unrecognized browser or device. Enter this 6-digit code to open the session:',
    expiry: 'This code expires in 15 minutes.',
    privacy: 'If you did not initiate this sign-in, never share this code and immediately change your team password from a pharmacy workstation.',
  },
};

const REMOTE_SECURITY_COPY = {
  fr: {
    brandSub: 'Pharmacie · Québec',
    badge: 'Sécurité',
    events: {
      enrolled: {
        subject: 'Pharmasoins — Accès à distance activé',
        title: 'Accès à distance activé',
        lead: 'La synchronisation chiffrée à distance vient d’être activée pour le dossier de votre pharmacie.',
      },
      password_changed: {
        subject: 'Pharmasoins — Mot de passe d’accès à distance modifié',
        title: 'Mot de passe mis à jour',
        lead: 'Le mot de passe d’équipe de votre accès à distance a été modifié. Toutes les autres sessions et appareils approuvés ont été déconnectés par sécurité.',
      },
      sessions_revoked: {
        subject: 'Pharmasoins — Appareils distants déconnectés',
        title: 'Appareils distants déconnectés',
        lead: 'Toutes les sessions distantes et les navigateurs approuvés ont été révoqués. Un nouveau code par courriel sera exigé à la prochaine connexion.',
      },
      disabled: {
        subject: 'Pharmasoins — Accès à distance désactivé',
        title: 'Accès à distance désactivé',
        lead: 'L’accès à distance a été désactivé et la copie chiffrée distante a été supprimée du serveur. Vos dossiers locaux de pharmacie demeurent intacts.',
      },
    },
    privacy: 'Ce message ne contient aucune donnée patient. Si cette action est inattendue, vérifiez immédiatement l’accès de votre équipe sur votre poste en pharmacie.',
  },
  en: {
    brandSub: 'Pharmacy · Quebec',
    badge: 'Security',
    events: {
      enrolled: {
        subject: 'Pharmasoins — Remote access enabled',
        title: 'Remote access enabled',
        lead: 'End-to-end encrypted remote access has been enabled for your pharmacy workspace.',
      },
      password_changed: {
        subject: 'Pharmasoins — Remote access password updated',
        title: 'Password updated',
        lead: 'Your remote access team password was changed. All other remote sessions and trusted browsers have been signed out for security.',
      },
      sessions_revoked: {
        subject: 'Pharmasoins — Remote devices signed out',
        title: 'Remote devices signed out',
        lead: 'All remote sessions and trusted browsers have been revoked. Email verification will be required at the next remote sign-in.',
      },
      disabled: {
        subject: 'Pharmasoins — Remote access disabled',
        title: 'Remote access disabled',
        lead: 'Remote access was turned off and the remote encrypted mirror was deleted from the server. Your local pharmacy folder remains intact.',
      },
    },
    privacy: 'This notice contains no patient data. If this action was unexpected, check your team access immediately from a pharmacy workstation.',
  },
};

function renderRemoteEmailFrame({ brandSub, badge, title, greeting = 'Bonjour,', pharmacy = null, lead, code = null, note = '', privacy }) {
  const html = [
    '<!doctype html><html><body style="margin:0;padding:0;background:#f4f7fa;color:#12212b;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#f4f7fa;padding:24px 12px">',
    '<tr><td align="center">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:560px;background:#ffffff;border:1px solid #d9e4ec;border-radius:16px;overflow:hidden">',
    '<tr><td style="background:#086b65;padding:18px 24px">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>',
    '<td style="vertical-align:middle">',
    '<span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:8px;background:rgba(255,255,255,0.18);color:#ffffff;font-weight:800;font-size:18px;vertical-align:middle;margin-right:10px">+</span>',
    `<span style="display:inline-block;vertical-align:middle"><span style="display:block;color:#ffffff;font-size:17px;font-weight:700;line-height:1.2">Pharmasoins</span><span style="display:block;color:#d6efec;font-size:12px;line-height:1.25">${escapeHtml(brandSub)}</span></span>`,
    '</td>',
    `<td align="right" style="vertical-align:middle"><span style="display:inline-block;padding:5px 10px;border-radius:999px;background:rgba(255,255,255,0.16);border:1px solid rgba(255,255,255,0.3);color:#ffffff;font-size:12px;font-weight:700">${escapeHtml(badge)}</span></td>`,
    '</tr></table></td></tr>',
    '<tr><td style="padding:24px">',
    `<p style="margin:0 0 8px;font-size:15px;color:#3e5260">${escapeHtml(greeting)}</p>`,
    `<h1 style="margin:0 0 10px;font-size:21px;line-height:1.28;color:#0e2534;font-weight:700">${escapeHtml(title)}</h1>`,
    ...(pharmacy ? [`<p style="margin:0 0 12px"><span style="display:inline-block;padding:6px 12px;border-radius:8px;background:#eef6f6;border:1px solid #cce3e1;color:#086b65;font-size:13px;font-weight:600">${escapeHtml(pharmacy)}</span></p>`] : []),
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#273c4a">${escapeHtml(lead)}</p>`,
    ...(code ? [`<div style="margin:0 0 14px;padding:16px;text-align:center;background:#f4f7fa;border:1px solid #d5e2ea;border-radius:12px"><span style="font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:30px;font-weight:800;letter-spacing:0.25em;color:#086b65">${escapeHtml(code)}</span></div>`] : []),
    ...(note ? [`<p style="margin:0 0 12px;font-size:13px;color:#5a6b74">${escapeHtml(note)}</p>`] : []),
    `<p style="margin:0;padding-top:12px;border-top:1px solid #e6edf3;color:#5a6b74;font-size:12px;line-height:1.45">${escapeHtml(privacy)}</p>`,
    '</td></tr></table></td></tr></table></body></html>',
  ].join('');
  return html;
}

/**
 * Send a 6-digit email verification code for opt-in zero-knowledge remote access.
 * Strictly zero-PHI: accepts only { to, code, pharmacyName, locale }.
 */
export async function sendRemoteAccessCodeEmail(env, {
  to, code, pharmacyName = '', locale = 'fr',
} = {}, fetchImpl = fetch) {
  if (typeof to !== 'string' || !EMAIL.test(to.trim())) return { ok: false, code: 'email-invalid' };
  const cleanCode = String(code ?? '').trim();
  if (!/^\d{6}$/.test(cleanCode)) return { ok: false, code: 'code-invalid' };
  if (!emailConfigured(env)) return { ok: false, code: 'email-unavailable' };

  const recipient = to.trim();
  const cleanPharmacy = typeof pharmacyName === 'string'
    ? pharmacyName.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  const pharmacy = cleanPharmacy || null;
  const copy = REMOTE_CODE_COPY[locale === 'en' ? 'en' : 'fr'];
  const from = contactEmailFrom(env);
  const text = [
    copy.greeting,
    '',
    ...(pharmacy ? [copy.pharmacy(pharmacy)] : []),
    copy.lead,
    cleanCode,
    '',
    copy.expiry,
    copy.privacy,
  ].join('\n');
  const html = renderRemoteEmailFrame({
    brandSub: copy.brandSub,
    badge: copy.badge,
    title: copy.title,
    greeting: copy.greeting,
    pharmacy: pharmacy ? copy.pharmacy(pharmacy) : null,
    lead: copy.lead,
    code: cleanCode,
    note: copy.expiry,
    privacy: copy.privacy,
  });

  let payload = null;
  try {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.RESEND_API_KEY.trim(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from, to: [recipient], subject: copy.subject, text, html }),
    });
    if (!res?.ok) return { ok: false, code: 'email-failed' };
    try { payload = await res.json(); } catch { payload = null; }
  } catch {
    return { ok: false, code: 'email-failed' };
  }
  return { ok: true, id: payload?.id ?? null };
}

/**
 * Send a 6-digit email verification code before opening a remote session on a new/untrusted device.
 * Strictly zero-PHI: accepts only { to, code, locale }.
 */
export async function sendRemoteLoginCodeEmail(env, {
  to, code, locale = 'fr',
} = {}, fetchImpl = fetch) {
  if (typeof to !== 'string' || !EMAIL.test(to.trim())) return { ok: false, code: 'email-invalid' };
  const cleanCode = String(code ?? '').trim();
  if (!/^\d{6}$/.test(cleanCode)) return { ok: false, code: 'code-invalid' };
  if (!emailConfigured(env)) return { ok: false, code: 'email-unavailable' };

  const recipient = to.trim();
  const copy = REMOTE_LOGIN_CODE_COPY[locale === 'en' ? 'en' : 'fr'];
  const from = contactEmailFrom(env);
  const text = [
    copy.greeting,
    '',
    copy.lead,
    cleanCode,
    '',
    copy.expiry,
    copy.privacy,
  ].join('\n');
  const html = renderRemoteEmailFrame({
    brandSub: copy.brandSub,
    badge: copy.badge,
    title: copy.title,
    greeting: copy.greeting,
    lead: copy.lead,
    code: cleanCode,
    note: copy.expiry,
    privacy: copy.privacy,
  });

  let payload = null;
  try {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.RESEND_API_KEY.trim(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from, to: [recipient], subject: copy.subject, text, html }),
    });
    if (!res?.ok) return { ok: false, code: 'email-failed' };
    try { payload = await res.json(); } catch { payload = null; }
  } catch {
    return { ok: false, code: 'email-failed' };
  }
  return { ok: true, id: payload?.id ?? null };
}

/**
 * Send a zero-PHI remote access security notification email (no IPs, no clinical data, no secrets).
 */
export async function sendRemoteSecurityNoticeEmail(env, {
  to, event = 'enrolled', locale = 'fr',
} = {}, fetchImpl = fetch) {
  if (typeof to !== 'string' || !EMAIL.test(to.trim())) return { ok: false, code: 'email-invalid' };
  if (!emailConfigured(env)) return { ok: false, code: 'email-unavailable' };
  const copy = REMOTE_SECURITY_COPY[locale === 'en' ? 'en' : 'fr'];
  const ev = copy.events[event];
  if (!ev) return { ok: false, code: 'event-invalid' };

  const recipient = to.trim();
  const from = contactEmailFrom(env);
  const greeting = locale === 'en' ? 'Hello,' : 'Bonjour,';
  const text = [greeting, '', ev.lead, '', copy.privacy].join('\n');
  const html = renderRemoteEmailFrame({
    brandSub: copy.brandSub,
    badge: copy.badge,
    title: ev.title,
    greeting,
    lead: ev.lead,
    privacy: copy.privacy,
  });

  try {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.RESEND_API_KEY.trim(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from, to: [recipient], subject: ev.subject, text, html }),
    });
    if (!res?.ok) return { ok: false, code: 'email-failed' };
    const payload = await res.json().catch(() => null);
    return { ok: true, id: payload?.id ?? null };
  } catch {
    return { ok: false, code: 'email-failed' };
  }
}
