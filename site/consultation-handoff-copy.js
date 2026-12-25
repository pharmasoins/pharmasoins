import { HANDOFF_COPY } from '/handoff-copy.js';

// S1/S2 founder redesign copy. `title`, `intro`, `storage`, `share`, `visit`, `create` and `show`
// carry the exact French wording from the 2026-11-29 specification; every other locale keeps the
// same meaning. Consent is limited to exactness plus encrypted transmission to the chosen pharmacy:
// answers stay in the patient's browser until that submission.
const supplemental = {
  fr: ['Demande de consultation', 'Remplissez le formulaire et remettez-le à votre pharmacien.', 'L’envoi en ligne n’est pas disponible pour le moment. Réessayez plus tard ou appelez votre pharmacie.', 'Révision', 'Demander un rappel', 'Aucune pharmacie n’offre de rappel pour le moment. Présentez votre formulaire à une pharmacie.'],
  en: ['Consultation request', 'Complete the form and give it to your pharmacist.', 'Online submission is unavailable right now. Try again later or call your pharmacy.', 'Review', 'Request a callback', 'No pharmacy offers callbacks right now. Present your form at a pharmacy.'],
  vi: ['Yêu cầu tư vấn', 'Hãy điền biểu mẫu và đưa cho nhà thuốc của bạn.', 'Hiện không thể gửi trực tuyến. Hãy thử lại sau hoặc gọi nhà thuốc.', 'Xem lại', 'Yêu cầu gọi lại', 'Hiện không có nhà thuốc nào nhận gọi lại. Hãy đưa biểu mẫu đến nhà thuốc.'],
  es: ['Solicitud de consulta', 'Complete el formulario y entréguelo a su farmacia.', 'El envío en línea no está disponible por el momento. Inténtelo más tarde o llame a su farmacia.', 'Revisión', 'Solicitar una llamada', 'Ninguna farmacia ofrece llamadas por el momento. Presente su formulario en una farmacia.'],
  el: ['Αίτημα συμβουλευτικής', 'Συμπληρώστε τη φόρμα και δώστε την στον φαρμακοποιό σας.', 'Η ηλεκτρονική υποβολή δεν είναι διαθέσιμη αυτή τη στιγμή. Δοκιμάστε αργότερα ή καλέστε το φαρμακείο σας.', 'Έλεγχος', 'Ζητήστε να σας καλέσουν', 'Κανένα φαρμακείο δεν δέχεται κλήσεις αυτή τη στιγμή. Παρουσιάστε τη φόρμα σε ένα φαρμακείο.'],
  it: ['Richiesta di consulenza', 'Compili il modulo e lo consegni al suo farmacista.', 'L’invio online non è disponibile al momento. Riprovi più tardi o chiami la sua farmacia.', 'Revisione', 'Richiedi una chiamata', 'Nessuna farmacia accetta richieste di richiamata al momento. Presenti il modulo in farmacia.'],
  'zh-Hans': ['咨询申请', '请填写表格并交给您的药剂师。', '目前无法在线提交。请稍后重试或致电您的药房。', '复核', '请求回电', '目前没有药房提供回电。请将表格交给药房。'],
  'zh-Hant': ['諮詢申請', '請填寫表格並交給您的藥師。', '目前無法線上提交。請稍後再試或致電您的藥局。', '覆核', '要求回電', '目前沒有藥局提供回電。請將表格交給藥局。'],
};

const consentCopy = {
  fr: ['Votre nom', 'Motif de la consultation', 'Indiquez le motif de la consultation.', 'Précisions (facultatif)', 'Modifier mes réponses', 'Je confirme que ces renseignements sont exacts et j’accepte qu’ils soient transmis de façon chiffrée à la pharmacie de mon choix.', 'Confidentialité', 'Je suis sur place', 'J’accepte de partager ce formulaire avec la pharmacie sélectionnée.', 'Le formulaire n’a pas été créé. Réessayez.', 'Copier le lien', 'Lien copié.', 'L’accès pharmacie n’est pas encore disponible.', 'Urgence : 911. Situation non urgente : Info-Santé 811, option 1.', 'Finaliser mon formulaire', 'Votre formulaire est prêt. Présentez ce code à votre pharmacien.', 'Formulaire mis à jour. Votre nouveau code remplace l’ancien.'],
  en: ['Your name', 'Reason for the consultation', 'Enter the reason for the consultation.', 'Details (optional)', 'Edit my answers', 'I confirm that this information is accurate and agree to transmit it in encrypted form to my chosen pharmacy.', 'Privacy', 'I am at the pharmacy', 'I agree to share this form with the selected pharmacy.', 'The form was not created. Try again.', 'Copy link', 'Link copied.', 'Pharmacy access is not yet available.', 'Emergency: 911. Non-urgent situation: Info-Santé 811, option 1.', 'Finalize my form', 'Your form is ready. Present this code at your pharmacy.', 'Form updated. Your new code replaces the old one.'],
  vi: ['Tên của bạn', 'Lý do tư vấn', 'Hãy cho biết lý do tư vấn.', 'Chi tiết (không bắt buộc)', 'Sửa câu trả lời', 'Tôi xác nhận rằng thông tin này là chính xác và đồng ý gửi nó dưới dạng mã hóa đến nhà thuốc tôi chọn.', 'Quyền riêng tư', 'Tôi đang ở nhà thuốc', 'Tôi đồng ý chia sẻ biểu mẫu này với nhà thuốc đã chọn.', 'Không tạo được biểu mẫu. Hãy thử lại.', 'Sao chép liên kết', 'Đã sao chép liên kết.', 'Nhà thuốc chưa thể truy cập.', 'Khẩn cấp: 911. Không khẩn cấp: Info-Santé 811, lựa chọn 1.', 'Hoàn tất biểu mẫu', 'Biểu mẫu của bạn đã sẵn sàng. Hãy xuất trình mã này tại nhà thuốc.', 'Đã cập nhật biểu mẫu. Mã mới thay thế mã cũ.'],
  es: ['Su nombre', 'Motivo de la consulta', 'Indique el motivo de la consulta.', 'Detalles (opcional)', 'Modificar mis respuestas', 'Confirmo que esta información es exacta y acepto transmitirla de forma cifrada a la farmacia que elija.', 'Privacidad', 'Estoy en la farmacia', 'Acepto compartir este formulario con la farmacia seleccionada.', 'No se creó el formulario. Inténtelo de nuevo.', 'Copiar enlace', 'Enlace copiado.', 'El acceso para farmacias aún no está disponible.', 'Emergencia: 911. Situación no urgente: Info-Santé 811, opción 1.', 'Finalizar mi formulario', 'Su formulario está listo. Presente este código en su farmacia.', 'Formulario actualizado. Su nuevo código reemplaza al anterior.'],
  el: ['Το όνομά σας', 'Λόγος της συμβουλευτικής', 'Επιλέξτε τον λόγο της συμβουλευτικής.', 'Λεπτομέρειες (προαιρετικά)', 'Αλλαγή απαντήσεων', 'Επιβεβαιώνω ότι αυτές οι πληροφορίες είναι ακριβείς και συμφωνώ να διαβιβαστούν κρυπτογραφημένες στο φαρμακείο της επιλογής μου.', 'Απόρρητο', 'Είμαι στο φαρμακείο', 'Συμφωνώ να μοιραστώ αυτή τη φόρμα με το επιλεγμένο φαρμακείο.', 'Η φόρμα δεν δημιουργήθηκε. Δοκιμάστε ξανά.', 'Αντιγραφή συνδέσμου', 'Ο σύνδεσμος αντιγράφηκε.', 'Η πρόσβαση για φαρμακεία δεν είναι ακόμη διαθέσιμη.', 'Επείγον: 911. Μη επείγουσα κατάσταση: Info-Santé 811, επιλογή 1.', 'Ολοκλήρωση της φόρμας', 'Η φόρμα σας είναι έτοιμη. Παρουσιάστε αυτόν τον κωδικό στο φαρμακείο.', 'Η φόρμα ενημερώθηκε. Ο νέος κωδικός αντικαθιστά τον παλιό.'],
  it: ['Il suo nome', 'Motivo della consulenza', 'Indichi il motivo della consulenza.', 'Dettagli (facoltativi)', 'Modifica le mie risposte', 'Confermo che queste informazioni sono esatte e accetto di trasmetterle in forma cifrata alla farmacia che scelgo.', 'Privacy', 'Sono in farmacia', 'Acconsento a condividere questo modulo con la farmacia selezionata.', 'Il modulo non è stato creato. Riprovi.', 'Copia collegamento', 'Collegamento copiato.', 'L’accesso per le farmacie non è ancora disponibile.', 'Emergenza: 911. Situazione non urgente: Info-Santé 811, opzione 1.', 'Finalizza il mio modulo', 'Il suo modulo è pronto. Presenti questo codice in farmacia.', 'Modulo aggiornato. Il nuovo codice sostituisce il precedente.'],
  'zh-Hans': ['您的姓名', '咨询原因', '请选择咨询原因。', '详细信息（选填）', '修改答案', '我确认这些信息准确无误，并同意将其以加密方式发送至我所选择的药房。', '隐私', '我在药房', '我同意与所选药房共享此表单。', '未能创建表格。请重试。', '复制链接', '链接已复制。', '药房入口暂不可用。', '紧急情况：911。非紧急情况：Info-Santé 811，选项 1。', '完成我的表格', '您的表格已准备好。请在药房出示此码。', '表格已更新。新代码替代旧代码。'],
  'zh-Hant': ['您的姓名', '諮詢原因', '請選擇諮詢原因。', '詳細資料（選填）', '修改答案', '我確認這些資訊準確無誤，並同意將其以加密方式傳送至我所選擇的藥局。', '隱私', '我在藥局', '我同意與所選藥局分享此表單。', '未能建立表格。請重試。', '複製連結', '連結已複製。', '藥局入口暫不可用。', '緊急情況：911。非緊急情況：Info-Santé 811，選項 1。', '完成我的表格', '您的表格已準備好。請在藥局出示此碼。', '表格已更新。新代碼取代舊代碼。'],
};

const qrCopy = {
  fr: ['Code QR de votre formulaire', 'Présentez ce code QR à la pharmacie pour transférer votre demande.'],
  en: ['QR code for your form', 'Show this QR code at the pharmacy to transfer your request.'],
  vi: ['Mã QR cho biểu mẫu của bạn', 'Hãy xuất trình mã QR này tại nhà thuốc để chuyển yêu cầu của bạn.'],
  es: ['Código QR de su formulario', 'Muestre este código QR en la farmacia para transferir su solicitud.'],
  el: ['Κωδικός QR της φόρμας σας', 'Δείξτε αυτόν τον κωδικό QR στο φαρμακείο για να μεταφέρετε το αίτημά σας.'],
  it: ['Codice QR del suo modulo', 'Mostri questo codice QR in farmacia per trasferire la sua richiesta.'],
  'zh-Hans': ['您的表格二维码', '请在药房出示此二维码以转移您的请求。'],
  'zh-Hant': ['您的表格 QR 碼', '請在藥局出示此 QR 碼以轉移您的請求。'],
};

const nameRequired = {
  fr: 'Indiquez votre nom.', en: 'Enter your name.', vi: 'Hãy nhập tên của bạn.', es: 'Indique su nombre.',
  el: 'Εισαγάγετε το όνομά σας.', it: 'Indichi il suo nome.', 'zh-Hans': '请输入您的姓名。', 'zh-Hant': '請輸入您的姓名。',
};

const firstNameRequired = {
  fr: 'Indiquez votre prénom.', en: 'Enter your first name.', vi: 'Hãy nhập tên gọi của bạn.', es: 'Indique su nombre de pila.',
  el: 'Εισαγάγετε το μικρό σας όνομα.', it: 'Indichi il suo nome di battesimo.', 'zh-Hans': '请输入您的名字。', 'zh-Hant': '請輸入您的名字。',
};

const emailInvalid = {
  fr: 'Indiquez une adresse courriel valide (ex. nom@exemple.ca) ou laissez ce champ vide.',
  en: 'Enter a valid email address (e.g. name@example.ca) or leave this field blank.',
  vi: 'Nhập địa chỉ email hợp lệ (vd. ten@vidu.ca) hoặc để trống trường này.',
  es: 'Indique un correo electrónico válido (p. ej. nombre@ejemplo.ca) o deje este campo vacío.',
  el: 'Εισαγάγετε έγκυρη διεύθυνση email (π.χ. onoma@example.ca) ή αφήστε το πεδίο κενό.',
  it: 'Indichi un indirizzo e-mail valido (es. nome@esempio.ca) o lasci il campo vuoto.',
  'zh-Hans': '请输入有效的电子邮箱地址（例如 name@example.ca），或留空。',
  'zh-Hant': '請輸入有效的電子郵件地址（例如 name@example.ca），或留空。',
};

const extraCopy = {
  fr: {
    codeNoHealth: 'Votre code ne contient aucun renseignement de santé.',
    callbackConfirm: 'Confirmer la demande de rappel',
    linkLabel: 'Lien pour accéder à votre formulaire :',
    qrCardTitle: 'Demande de consultation',
    qrCardSub: 'Pharmacie · Québec',
    qrCardStep1: '1. Présentez ce code QR au comptoir de votre pharmacie.',
    qrCardStep2: '2. Le pharmacien le scanne pour ouvrir votre demande.',
    qrCardEmergency: 'Urgence : 911 · Info-Santé : 811',
  },
  en: {
    codeNoHealth: 'Your code contains no health information.',
    callbackConfirm: 'Confirm callback request',
    linkLabel: 'Link to access your form:',
    qrCardTitle: 'Consultation request',
    qrCardSub: 'Pharmacy · Québec',
    qrCardStep1: '1. Show this QR code at your pharmacy counter.',
    qrCardStep2: '2. The pharmacist scans it to open your request.',
    qrCardEmergency: 'Emergency: 911 · Info-Santé: 811',
  },
  vi: {
    codeNoHealth: 'Mã của bạn không chứa thông tin sức khỏe.',
    callbackConfirm: 'Xác nhận yêu cầu gọi lại',
    linkLabel: 'Liên kết để truy cập biểu mẫu của bạn:',
    qrCardTitle: 'Yêu cầu tư vấn',
    qrCardSub: 'Nhà thuốc · Québec',
    qrCardStep1: '1. Xuất trình mã QR này tại quầy nhà thuốc của bạn.',
    qrCardStep2: '2. Dược sĩ quét mã để mở yêu cầu của bạn.',
    qrCardEmergency: 'Khẩn cấp: 911 · Info-Santé: 811',
  },
  es: {
    codeNoHealth: 'Su código no contiene información de salud.',
    callbackConfirm: 'Confirmar la solicitud de llamada',
    linkLabel: 'Enlace para acceder a su formulario:',
    qrCardTitle: 'Solicitud de consulta',
    qrCardSub: 'Farmacia · Québec',
    qrCardStep1: '1. Muestre este código QR en el mostrador de su farmacia.',
    qrCardStep2: '2. El farmacéutico lo escanea para abrir su solicitud.',
    qrCardEmergency: 'Emergencia: 911 · Info-Santé: 811',
  },
  el: {
    codeNoHealth: 'Ο κωδικός δεν περιέχει πληροφορίες υγείας.',
    callbackConfirm: 'Επιβεβαίωση αιτήματος κλήσης',
    linkLabel: 'Σύνδεσμος πρόσβασης στη φόρμα σας:',
    qrCardTitle: 'Αίτημα συμβουλευτικής',
    qrCardSub: 'Φαρμακείο · Κεμπέκ',
    qrCardStep1: '1. Δείξτε αυτόν τον κωδικό QR στο ταμείο του φαρμακείου σας.',
    qrCardStep2: '2. Ο φαρμακοποιός τον σαρώνει για να ανοίξει το αίτημά σας.',
    qrCardEmergency: 'Επείγον: 911 · Info-Santé: 811',
  },
  it: {
    codeNoHealth: 'Il codice non contiene informazioni sanitarie.',
    callbackConfirm: 'Conferma la richiesta di richiamata',
    linkLabel: 'Link per accedere al suo modulo:',
    qrCardTitle: 'Richiesta di consulenza',
    qrCardSub: 'Farmacia · Québec',
    qrCardStep1: '1. Mostri questo codice QR al banco della sua farmacia.',
    qrCardStep2: '2. Il farmacista lo scansiona per aprire la sua richiesta.',
    qrCardEmergency: 'Emergenza: 911 · Info-Santé: 811',
  },
  'zh-Hans': {
    codeNoHealth: '您的代码不含任何健康信息。',
    callbackConfirm: '确认回电请求',
    linkLabel: '访问您的表格的链接：',
    qrCardTitle: '咨询申请',
    qrCardSub: '药房 · 魁北克',
    qrCardStep1: '1. 请在您的药房柜台出示此二维码。',
    qrCardStep2: '2. 药剂师扫描后即可打开您的申请。',
    qrCardEmergency: '紧急情况：911 · Info-Santé：811',
  },
  'zh-Hant': {
    codeNoHealth: '您的代碼不含任何健康資訊。',
    callbackConfirm: '確認回電請求',
    linkLabel: '存取您的表單連結：',
    qrCardTitle: '諮詢申請',
    qrCardSub: '藥局 · 魁北克',
    qrCardStep1: '1. 請在您的藥局櫃檯出示此 QR 碼。',
    qrCardStep2: '2. 藥師掃描後即可開啟您的申請。',
    qrCardEmergency: '緊急情況：911 · Info-Santé：811',
  },
};

export const openStandalone = {
  fr: 'Ouvrir le formulaire', en: 'Open the form', vi: 'Mở biểu mẫu', es: 'Abrir el formulario',
  el: 'Άνοιγμα φόρμας', it: 'Apri il modulo', 'zh-Hans': '打开表格', 'zh-Hant': '開啟表格',
};

const callbackConsent = {
  fr: 'J’accepte de partager ce formulaire avec la pharmacie sélectionnée.',
  en: 'I agree to share this form with the selected pharmacy.',
  vi: 'Tôi đồng ý chia sẻ biểu mẫu này với nhà thuốc đã chọn.',
  es: 'Acepto compartir este formulario con la farmacia seleccionada.',
  el: 'Συμφωνώ να κοινοποιήσω τη φόρμα στο επιλεγμένο φαρμακείο.',
  it: 'Acconsento a condividere il modulo con la farmacia selezionata.',
  'zh-Hans': '我同意与所选药房共享此表单。',
  'zh-Hant': '我同意與所選藥局分享此表單。',
};

export function handoffCopy(locale) {
  const [title, intro, closed, review, callback, empty] = supplemental[locale] ?? supplemental.fr;
  const [yourName, consultationReason, reasonRequired, details, edit, storage, privacy, visit, share,
    createFailed, copyLink, copied, professionalClosed, emergency, create, show, updated] = consentCopy[locale] ?? consentCopy.fr;
  const [qrLabel, qrNotice] = qrCopy[locale] ?? qrCopy.fr;
  return { ...(HANDOFF_COPY[locale] ?? HANDOFF_COPY.fr), title, intro, closed, review, callback, empty,
    yourName, consultationReason, reasonRequired, details, edit, storage, privacy, visit, share,
    createFailed, copyLink, copied, professionalClosed, emergency, create, show, updated, qrLabel, qrNotice,
    ...(extraCopy[locale] ?? extraCopy.fr),
    nameRequired: nameRequired[locale] ?? nameRequired.fr,
    firstNameRequired: firstNameRequired[locale] ?? firstNameRequired.fr,
    emailInvalid: emailInvalid[locale] ?? emailInvalid.fr,
    callbackConsent: callbackConsent[locale] ?? callbackConsent.fr };
}
