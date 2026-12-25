import { handoffCopy } from '/consultation-handoff-copy.js';
import { followupCopy, followupDate } from '/consultation-followup-copy.js';

const $ = (id) => document.getElementById(id);

function safeHref(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.startsWith('//')) return '';
  if (/^\/(?!\/)/.test(raw)) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch { /* invalid URL */ }
  return '';
}
const root = '/relay/v1/handoff/';
const text = () => handoffCopy(document.documentElement.lang);

// Display-only formatting for the patient-held access code: 12-char Base32 codes group
// as XXXX-XXXX-XXXX, legacy 6-digit PINs as XXX XXX. Never used for encryption.
const ACCESS_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]+$/;
const PATIENT_CONSENT_VERSION = '2026-12-loi25-rgam-v1';
const PRIVACY_CONSENT_COPY = {
  fr: {
    title: 'Confidentialité et suivi à distance',
    summaryLine: 'Vos réponses servent uniquement à votre évaluation en pharmacie et sont envoyées de façon chiffrée. Urgence : 911 ou Info-Santé 811.',
    toggleOpen: 'Afficher les détails du consentement',
    toggleClose: 'Masquer les détails',
    purpose: 'Pourquoi : ces informations aident votre pharmacien à évaluer votre situation et à assurer votre suivi.',
    storage: 'Protection des données : votre dossier reste à votre pharmacie. L’envoi par code QR est chiffré et supprimé du serveur après au plus 24 h. Un outil informatique au Canada (ou localement à la pharmacie) peut aider à organiser la note sans vos renseignements personnels directs; celle-ci demeure toujours vérifiée par le pharmacien.',
    remote: 'Suivi à distance et urgence : vous acceptez un suivi à distance, tout en pouvant consulter en personne à la pharmacie. En cas d’urgence, appelez le 911 ou Info-Santé 811.',
    rightsPrefix: 'Vos droits : vous pouvez demander l’accès, la correction ou le retrait de votre consentement auprès du responsable de la confidentialité de votre pharmacie (ou ',
    rightsSuffix: ' pour le site).',
    label: 'Je confirme que ces renseignements sont exacts, j’accepte leur transmission chiffrée à la pharmacie de mon choix ainsi que les conditions de confidentialité et de suivi.',
    error: 'Veuillez confirmer l’exactitude de vos renseignements et accepter les conditions de confidentialité et de suivi avant d’envoyer.',
  },
  en: {
    title: 'Privacy & Remote Follow-up',
    summaryLine: 'Your answers are used only for your pharmacy care and sent in encrypted form. Emergency: 911 or Info-Santé 811.',
    toggleOpen: 'Show consent details',
    toggleClose: 'Hide details',
    purpose: 'Why: this information helps your pharmacist assess your situation and provide follow-up care.',
    storage: 'Data protection: your file stays at your pharmacy. Offline QR submission stays on your device until scanned; if using an online pharmacy poster, encrypted data is deleted from the server after at most 24 hours. Any optional note-structuring tool never receives your direct personal identifiers and is always reviewed by the pharmacist.',
    remote: 'Remote care & urgent help: you agree to remote follow-up, knowing an in-person pharmacy visit remains available. In an emergency, call 911 or Info-Santé 811.',
    rightsPrefix: 'Your rights: you can ask to view, correct, or withdraw your consent through your pharmacy’s privacy contact (or ',
    rightsSuffix: ' for the website).',
    label: 'I confirm this information is accurate and accept its encrypted transmission to my chosen pharmacy and the privacy and follow-up terms.',
    error: 'Please confirm accuracy and accept the privacy and follow-up terms before sending.',
  },
  vi: {
    title: 'Quyền riêng tư và theo dõi từ xa',
    summaryLine: 'Câu trả lời của bạn chỉ dùng cho việc chăm sóc tại nhà thuốc và được mã hóa. Khẩn cấp: gọi 911 hoặc Info-Santé 811.',
    toggleOpen: 'Xem chi tiết đồng ý',
    toggleClose: 'Ẩn chi tiết',
    purpose: 'Mục đích: thông tin này giúp dược sĩ đánh giá tình trạng của bạn và theo dõi điều trị.',
    storage: 'Bảo vệ dữ liệu: hồ sơ của bạn được lưu tại nhà thuốc. Mã QR ngoại tuyến chỉ nằm trên thiết bị của bạn cho đến khi được quét tại quầy; nếu gửi qua áp phích trực tuyến của nhà thuốc, dữ liệu mã hóa sẽ bị xóa khỏi máy chủ sau tối đa 24 giờ.',
    remote: 'Theo dõi từ xa và khẩn cấp: bạn đồng ý theo dõi từ xa và vẫn có thể đến trực tiếp nhà thuốc. Khi khẩn cấp, hãy gọi 911 hoặc Info-Santé 811.',
    rightsPrefix: 'Quyền của bạn: bạn có thể yêu cầu xem, chỉnh sửa hoặc rút lại sự đồng ý với người phụ trách quyền riêng tư của nhà thuốc (hoặc ',
    rightsSuffix: ' cho trang web).',
    label: 'Tôi xác nhận thông tin này là chính xác và đồng ý gửi thông tin đã mã hóa đến nhà thuốc tôi chọn cùng các điều khoản về quyền riêng tư và theo dõi.',
    error: 'Vui lòng xác nhận tính chính xác và đồng ý với điều khoản quyền riêng tư trước khi gửi.',
  },
  es: {
    title: 'Privacidad y seguimiento a distancia',
    summaryLine: 'Sus respuestas se utilizan únicamente para su atención en farmacia y se cifran. Urgencia: 911 o Info-Santé 811.',
    toggleOpen: 'Mostrar los detalles del consentimiento',
    toggleClose: 'Ocultar detalles',
    purpose: 'Finalidad: esta información ayuda a su farmacéutico a evaluar su situación y asegurar su seguimiento.',
    storage: 'Protección de datos: su expediente permanece en su farmacia. El código QR sin conexión queda en su dispositivo hasta ser escaneado en el mostrador; si usa un cartel en línea de la farmacia, los datos cifrados se eliminan del servidor en un máximo de 24 horas.',
    remote: 'Seguimiento a distancia y urgencia: acepta el seguimiento a distancia, sabiendo que siempre puede acudir en persona. En caso de urgencia, llame al 911 o a Info-Santé 811.',
    rightsPrefix: 'Sus derechos: puede solicitar acceso, corrección o retirar su consentimiento ante el responsable de privacidad de su farmacia (o ',
    rightsSuffix: ' para el sitio web).',
    label: 'Confirmo que esta información es exacta y acepto su transmisión cifrada a la farmacia de mi elección y las condiciones de privacidad y seguimiento.',
    error: 'Por favor confirme la exactitud de sus datos y acepte las condiciones de privacidad antes de enviar.',
  },
  el: {
    title: 'Απόρρητο και απομακρυσμένη παρακολούθηση',
    summaryLine: 'Οι απαντήσεις σας χρησιμοποιούνται μόνο για τη φροντίδα σας στο φαρμακείο και είναι κρυπτογραφημένες. Έκτακτη ανάγκη: 911 ή Info-Santé 811.',
    toggleOpen: 'Εμφάνιση λεπτομερειών συγκατάθεσης',
    toggleClose: 'Απόκρυψη λεπτομερειών',
    purpose: 'Σκοπός: αυτές οι πληροφορίες βοηθούν τον φαρμακοποιό σας να αξιολογήσει την κατάστασή σας και να σας παρακολουθήσει.',
    storage: 'Προστασία δεδομένων: ο φάκελός σας παραμένει στο φαρμακείο σας. Ο κωδικός QR εκτός σύνδεσης παραμένει στη συσκευή σας έως ότου σαρωθεί στον πάγκο· σε διαδικτυακή αποστολή, τα κρυπτογραφημένα δεδομένα διαγράφονται από τον διακομιστή το αργότερο σε 24 ώρες.',
    remote: 'Απομακρυσμένη φροντίδα και επείγοντα: αποδέχεστε την απομακρυσμένη παρακολούθηση, ενώ μπορείτε πάντα να επισκεφθείτε το φαρμακείο. Σε επείγουσα ανάγκη καλέστε 911 ή Info-Santé 811.',
    rightsPrefix: 'Τα δικαιώματά σας: μπορείτε να ζητήσετε πρόσβαση, διόρθωση ή ανάκληση συγκατάθεσης από τον υπεύθυνο απορρήτου του φαρμακείου σας (ή ',
    rightsSuffix: ' για τον ιστότοπο).',
    label: 'Επιβεβαιώνω ότι οι πληροφορίες είναι ακριβείς και αποδέχομαι την κρυπτογραφημένη διαβίβασή τους στο φαρμακείο επιλογής μου καθώς και τους όρους απορρήτου.',
    error: 'Επιβεβαιώστε την ακρίβεια των στοιχείων και αποδεχθείτε τους όρους απορρήτου πριν από την αποστολή.',
  },
  it: {
    title: 'Riservatezza e monitoraggio a distanza',
    summaryLine: 'Le sue risposte servono unicamente alla valutazione in farmacia e sono cifrate. Urgenza: 911 o Info-Santé 811.',
    toggleOpen: 'Mostra i dettagli del consenso',
    toggleClose: 'Nascondi dettagli',
    purpose: 'Finalità: queste informazioni aiutano il farmacista a valutare la sua situazione e ad assicurare il monitoraggio.',
    storage: 'Protezione dei dati: la sua scheda resta nella sua farmacia. Il codice QR offline resta sul dispositivo finché non viene scansionato al banco; in caso di invio online, i dati cifrati vengono eliminati dal server entro al massimo 24 ore.',
    remote: 'Monitoraggio a distanza e urgenze: accetta il monitoraggio a distanza, potendo comunque recarsi in farmacia di persona. In caso di urgenza, chiami il 911 o Info-Santé 811.',
    rightsPrefix: 'I suoi diritti: può richiedere accesso, rettifica o revoca del consenso al responsabile della riservatezza della farmacia (o ',
    rightsSuffix: ' per il sito).',
    label: 'Confermo che queste informazioni sono esatte e accetto la loro trasmissione cifrata alla farmacia scelta nonché le condizioni di riservatezza e monitoraggio.',
    error: 'Confermi l’esattezza delle informazioni e accetti le condizioni di riservatezza prima di inviare.',
  },
  'zh-Hans': {
    title: '隐私与远程随访',
    summaryLine: '您的回答仅用于药房临床评估并以加密方式处理。紧急情况请拨打 911 或 Info-Santé 811。',
    toggleOpen: '显示同意详情',
    toggleClose: '隐藏详情',
    purpose: '用途：这些信息帮助药剂师评估您的情况并提供随访照护。',
    storage: '数据保护：您的档案保存在药房本地。离线二维码仅留在您的设备上直至在柜台扫描；若使用药房在线海报提交，加密数据最多 24 小时后即从服务器删除。',
    remote: '远程随访与紧急情况：您同意远程随访，同时仍可随时亲自前往药房。紧急情况请拨打 911 或 Info-Santé 811。',
    rightsPrefix: '您的权利：您可向药房隐私负责人申请查阅、更正或撤回同意（网站相关请联系 ',
    rightsSuffix: '）。',
    label: '我确认所填信息准确无误，并同意将其加密发送至我选择的药房，同时接受隐私与随访条款。',
    error: '请先确认信息准确并同意隐私与随访条款后再提交。',
  },
  'zh-Hant': {
    title: '隱私與遠距追蹤',
    summaryLine: '您的回答僅用於藥局臨床評估並以加密方式處理。緊急情況請撥打 911 或 Info-Santé 811。',
    toggleOpen: '顯示同意詳情',
    toggleClose: '隱藏詳情',
    purpose: '用途：這些資訊協助藥師評估您的情況並提供追蹤照護。',
    storage: '資料保護：您的檔案保存在藥局本地。離線 QR 碼僅留在您的裝置上直到在櫃台掃描；若使用藥局線上海報提交，加密資料最多 24 小時後即從伺服器刪除。',
    remote: '遠距追蹤與緊急情況：您同意遠距追蹤，同時仍可隨時親自前往藥局。緊急情況請撥打 911 或 Info-Santé 811。',
    rightsPrefix: '您的權利：您可向藥局隱私負責人申請查閱、更正或撤回同意（網站相關請聯絡 ',
    rightsSuffix: '）。',
    label: '我確認所填資訊正確無誤，並同意將其加密傳送至我選擇的藥局，同時接受隱私與追蹤條款。',
    error: '請先確認資訊正確並同意隱私與追蹤條款後再送出。',
  },
};
function publicStatusResumeUrl(receipt) {
  const ps = receipt?.publicStatus;
  if (!ps?.mailboxId || !ps?.submissionId || !ps?.statusKey || !ps?.statusAuth) return '';
  const params = new URLSearchParams({
    mb: ps.mailboxId,
    sid: ps.submissionId,
    k: ps.statusKey,
    a: ps.statusAuth,
  });
  if (receipt.caseCode) params.set('cc', String(receipt.caseCode).slice(0, 16));
  if (receipt.pharmacyName) params.set('pn', String(receipt.pharmacyName).slice(0, 160));
  const lang = receipt.locale || document.documentElement?.lang || 'fr';
  if (lang) params.set('l', lang);
  return `${location.origin}/suivi#${params.toString()}`;
}
function formatHandoffPin(raw) {
  const value = String(raw ?? '').trim();
  const tokens = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[\s\u2010-\u2015-]+/)
    .filter(Boolean);
  if (
    tokens.length === 3
    && /^[a-z]{3,12}$/i.test(tokens[0])
    && /^[a-z]{3,12}$/i.test(tokens[1])
    && /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/i.test(tokens[2])
  ) {
    return `${tokens[0].toLowerCase()}-${tokens[1].toLowerCase()}-${tokens[2].toUpperCase()}`;
  }
  const words = tokens.map((word) => word.toLowerCase());
  if (words.length >= 2 && words.length <= 8 && words.every((word) => /^[a-z]{3,12}$/.test(word))) {
    return words.join('-');
  }
  const compact = value.replace(/[\s-]+/g, '').toUpperCase();
  if (/^\d{6}$/.test(compact)) return `${compact.slice(0, 3)} ${compact.slice(3, 6)}`;
  if (compact.length === 12 && ACCESS_CODE_RE.test(compact)) {
    return `${compact.slice(0, 4)}-${compact.slice(4, 8)}-${compact.slice(8, 12)}`;
  }
  if (compact.length === 10 && ACCESS_CODE_RE.test(compact)) {
    return `${compact.slice(0, 5)}-${compact.slice(5, 10)}`;
  }
  return value;
}

const RECEIPT_EXTRA = {
  fr: {
    directSentHeading: 'Demande transmise directement à la pharmacie',
    directSentNote: 'Votre dossier confidentiel a été transmis à {pharmacy}.',
    directSentCode: 'Référence : {code}',
    backupQrShow: 'Afficher le code QR de secours',
    backupQrHide: 'Masquer le code QR de secours',
    pinQrHeading: 'Présentez ce code QR et le code d’accès au comptoir',
    vaultQrHeading: 'Présentez ce code QR au comptoir',
    pinQrExpiry: 'Le code d’accès est valide 7 jours et doit être conservé séparément de l’image.',
    vaultQrExpiry: 'Votre demande est chiffrée hors ligne sur votre appareil pour {pharmacy} et n’a pas encore été envoyée. Présentez ce code QR au comptoir pour qu’il soit balayé.',
    defaultPharmacy: 'votre pharmacie',
    copyEncrypted: 'Copier le code chiffré',
    copiedEncrypted: 'Code chiffré copié.',
    sending: 'Envoi chiffré en cours…',
  },
  en: {
    directSentHeading: 'Request sent directly to your pharmacy',
    directSentNote: 'Your confidential dossier was delivered to {pharmacy}.',
    directSentCode: 'Reference: {code}',
    backupQrShow: 'Show backup QR code',
    backupQrHide: 'Hide backup QR code',
    pinQrHeading: 'Present this QR code and the access code at the counter',
    vaultQrHeading: 'Present this QR code at the counter',
    pinQrExpiry: 'The access code is valid for 7 days and must be kept separately from the image.',
    vaultQrExpiry: 'Your form is encrypted offline on this device for {pharmacy} and has not been transmitted yet. Show this QR code at the counter to be scanned.',
    defaultPharmacy: 'your pharmacy',
    copyEncrypted: 'Copy encrypted code',
    copiedEncrypted: 'Encrypted code copied.',
    sending: 'Encrypting and sending…',
  },
  vi: {
    directSentHeading: 'Yêu cầu đã được gửi trực tiếp đến nhà thuốc',
    directSentNote: 'Hồ sơ bảo mật của bạn đã được chuyển đến {pharmacy}.',
    directSentCode: 'Mã tham chiếu: {code}',
    backupQrShow: 'Hiện mã QR dự phòng',
    backupQrHide: 'Ẩn mã QR dự phòng',
    pinQrHeading: 'Xuất trình mã QR và mã truy cập này tại quầy',
    vaultQrHeading: 'Xuất trình mã QR này tại quầy',
    pinQrExpiry: 'Mã truy cập có hiệu lực 7 ngày và phải được giữ riêng khỏi hình ảnh.',
    vaultQrExpiry: 'Biểu mẫu của bạn đã được mã hóa ngoại tuyến trên thiết bị cho {pharmacy} và chưa được gửi đi. Hãy xuất trình mã QR này tại quầy để quét.',
    defaultPharmacy: 'nhà thuốc của bạn',
    copyEncrypted: 'Sao chép mã đã mã hóa',
    copiedEncrypted: 'Đã sao chép mã đã mã hóa.',
    sending: 'Đang mã hóa và gửi…',
  },
  es: {
    directSentHeading: 'Solicitud enviada directamente a la farmacia',
    directSentNote: 'Su expediente confidencial se ha enviado a {pharmacy}.',
    directSentCode: 'Referencia: {code}',
    backupQrShow: 'Mostrar el código QR de respaldo',
    backupQrHide: 'Ocultar el código QR de respaldo',
    pinQrHeading: 'Presente este código QR y el código de acceso en el mostrador',
    vaultQrHeading: 'Presente este código QR en el mostrador',
    pinQrExpiry: 'El código de acceso es válido durante 7 días y debe conservarse por separado de la imagen.',
    vaultQrExpiry: 'Su formulario está cifrado sin conexión en su dispositivo para {pharmacy} y aún no se ha enviado. Muestre este código QR en el mostrador para escanearlo.',
    defaultPharmacy: 'su farmacia',
    copyEncrypted: 'Copiar código cifrado',
    copiedEncrypted: 'Código cifrado copiado.',
    sending: 'Cifrando y enviando…',
  },
  el: {
    directSentHeading: 'Το αίτημα στάλθηκε απευθείας στο φαρμακείο',
    directSentNote: 'Ο εμπιστευτικός σας φάκελος διαβιβάστηκε στο {pharmacy}.',
    directSentCode: 'Αναφορά: {code}',
    backupQrShow: 'Εμφάνιση εφεδρικού κωδικού QR',
    backupQrHide: 'Απόκρυψη εφεδρικού κωδικού QR',
    pinQrHeading: 'Παρουσιάστε αυτόν τον κωδικό QR και τον κωδικό πρόσβασης στο ταμείο',
    vaultQrHeading: 'Παρουσιάστε αυτόν τον κωδικό QR στο ταμείο',
    pinQrExpiry: 'Ο κωδικός πρόσβασης ισχύει για 7 ημέρες και πρέπει να φυλάσσεται χωριστά από την εικόνα.',
    vaultQrExpiry: 'Η αίτησή σας έχει κρυπτογραφηθεί εκτός σύνδεσης στη συσκευή σας για {pharmacy} και δεν έχει σταλεί ακόμη. Δείξτε αυτόν τον κωδικό QR στο ταμείο για σάρωση.',
    defaultPharmacy: 'το φαρμακείο σας',
    copyEncrypted: 'Αντιγραφή κρυπτογραφημένου κωδικού',
    copiedEncrypted: 'Ο κρυπτογραφημένος κωδικός αντιγράφηκε.',
    sending: 'Κρυπτογράφηση και αποστολή…',
  },
  it: {
    directSentHeading: 'Richiesta inviata direttamente alla farmacia',
    directSentNote: 'Il suo fascicolo riservato è stato trasmesso a {pharmacy}.',
    directSentCode: 'Riferimento: {code}',
    backupQrShow: 'Mostra il codice QR di riserva',
    backupQrHide: 'Nascondi il codice QR di riserva',
    pinQrHeading: 'Presenti questo codice QR e il codice di accesso al banco',
    vaultQrHeading: 'Presenti questo codice QR al banco',
    pinQrExpiry: 'Il codice di accesso è valido 7 giorni e deve essere conservato separatamente dall’immagine.',
    vaultQrExpiry: 'Il modulo è cifrato offline sul dispositivo per {pharmacy} e non è stato ancora inviato. Mostri questo codice QR al banco per la scansione.',
    defaultPharmacy: 'la sua farmacia',
    copyEncrypted: 'Copia codice cifrato',
    copiedEncrypted: 'Codice cifrato copiato.',
    sending: 'Crittografia e invio in corso…',
  },
  'zh-Hans': {
    directSentHeading: '请求已直接发送至药房',
    directSentNote: '您的保密档案已发送至 {pharmacy}。',
    directSentCode: '参考编号：{code}',
    backupQrShow: '显示备用二维码',
    backupQrHide: '隐藏备用二维码',
    pinQrHeading: '请在柜台出示此二维码和访问码',
    vaultQrHeading: '请在柜台出示此二维码',
    pinQrExpiry: '访问码有效期为 7 天，请与图片分开保存。',
    vaultQrExpiry: '您的表格已在本地设备中为 {pharmacy} 加密，尚未在线发送。请到柜台出示此二维码供扫描。',
    defaultPharmacy: '您的药房',
    copyEncrypted: '复制加密代码',
    copiedEncrypted: '加密代码已复制。',
    sending: '正在加密并发送…',
  },
  'zh-Hant': {
    directSentHeading: '請求已直接傳送至藥局',
    directSentNote: '您的機密檔案已傳送至 {pharmacy}。',
    directSentCode: '參考編號：{code}',
    backupQrShow: '顯示備用 QR 碼',
    backupQrHide: '隱藏備用 QR 碼',
    pinQrHeading: '請在櫃台出示此 QR 碼和存取碼',
    vaultQrHeading: '請在櫃台出示此 QR 碼',
    pinQrExpiry: '存取碼有效期為 7 天，請與圖片分開保存。',
    vaultQrExpiry: '您的表單已在本機裝置為 {pharmacy} 加密，尚未線上傳送。請至櫃台出示此 QR 碼掃描。',
    defaultPharmacy: '您的藥局',
    copyEncrypted: '複製加密代碼',
    copiedEncrypted: '加密代碼已複製。',
    sending: '正在加密並傳送…',
  },
};
const extraText = (locale) => RECEIPT_EXTRA[locale] ?? RECEIPT_EXTRA.fr;

export async function handoffFetch(action, payload, { timeoutMs, headers, signal } = {}) {
  if (signal?.aborted) return { ok: false, code: 'aborted', aborted: true };
  const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0;
  const controller = hasTimeout && typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  let didTimeout = false;
  let onExternalAbort = null;
  if (controller) {
    timer = globalThis.setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, timeoutMs);
    if (signal && typeof signal.addEventListener === 'function') {
      onExternalAbort = () => controller.abort();
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const fetchSignal = controller ? controller.signal : signal;
  const reqHeaders = {
    ...(headers && typeof headers === 'object' ? headers : {}),
    ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
  };
  try {
    const response = await fetch(root + action, {
      cache: 'no-store',
      ...(fetchSignal ? { signal: fetchSignal } : {}),
      ...(Object.keys(reqHeaders).length ? { headers: reqHeaders } : {}),
      ...(payload === undefined ? {} : {
        method: 'POST', body: JSON.stringify(payload),
      }),
    });
    return await response.json();
  } catch (err) {
    if (signal?.aborted && !didTimeout) {
      return { ok: false, code: 'aborted', aborted: true };
    }
    if (didTimeout || err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      return { ok: false, code: 'timeout', timedOut: true };
    }
    return { ok: false, code: 'intake-unavailable' };
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
    if (onExternalAbort && signal && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';

function roundedRect(pen, x, y, width, height, radius) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  pen.beginPath();
  pen.moveTo(x + r, y);
  pen.lineTo(x + width - r, y);
  pen.quadraticCurveTo(x + width, y, x + width, y + r);
  pen.lineTo(x + width, y + height - r);
  pen.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  pen.lineTo(x + r, y + height);
  pen.quadraticCurveTo(x, y + height, x, y + height - r);
  pen.lineTo(x, y + r);
  pen.quadraticCurveTo(x, y, x + r, y);
  pen.closePath();
}

function wrapText(pen, value, maxWidth) {
  const words = String(value ?? '').split(/\s+/).filter(Boolean);
  const lines = [];
  const measure = (line) => (typeof pen.measureText === 'function'
    ? pen.measureText(line).width
    : line.length * 9);
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// The emblem is drawn with Canvas2D primitives only: no Image load, so a card can call
// canvas.toDataURL() immediately without racing an asynchronous logo decode.
export function drawPharmasoinsMark(pen, x, y, size) {
  if (!pen || !(size > 0)) return;
  const radius = size * 0.24;
  const gradient = pen.createLinearGradient(x, y, x + size, y + size);
  gradient.addColorStop(0, '#086b65');
  gradient.addColorStop(0.52, '#156784');
  gradient.addColorStop(1, '#2459a2');
  pen.save();

  roundedRect(pen, x, y, size, size, radius);
  pen.fillStyle = gradient;
  pen.fill();

  // Subtle inner white ring.
  roundedRect(pen, x + size * 0.055, y + size * 0.055, size * 0.89, size * 0.89,
    Math.max(2, radius * 0.82));
  pen.strokeStyle = 'rgba(255, 255, 255, 0.34)';
  pen.lineWidth = Math.max(1, size * 0.025);
  pen.stroke();

  // Care leaf in the top-right corner.
  pen.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  pen.lineWidth = Math.max(1.2, size * 0.055);
  pen.lineCap = 'round';
  pen.lineJoin = 'round';
  pen.beginPath();
  pen.moveTo(x + size * 0.62, y + size * 0.36);
  pen.bezierCurveTo(x + size * 0.67, y + size * 0.17, x + size * 0.84, y + size * 0.15,
    x + size * 0.84, y + size * 0.15);
  pen.bezierCurveTo(x + size * 0.86, y + size * 0.31, x + size * 0.75, y + size * 0.4,
    x + size * 0.62, y + size * 0.36);
  pen.stroke();
  pen.beginPath();
  pen.moveTo(x + size * 0.63, y + size * 0.36);
  pen.lineTo(x + size * 0.72, y + size * 0.27);
  pen.stroke();

  // Crisp white pharmacy cross, exactly centred.
  const bar = size * 0.15;
  const arm = size * 0.27;
  const cx = x + size / 2;
  const cy = y + size / 2;
  pen.fillStyle = '#fff';
  roundedRect(pen, cx - arm, cy - bar / 2, arm * 2, bar, bar / 2);
  pen.fill();
  roundedRect(pen, cx - bar / 2, cy - arm, bar, arm * 2, bar / 2);
  pen.fill();
  pen.restore();
}

// A white quiet zone makes the QR scannable on both page themes.
export function drawHandoff(canvas, rows, { withLogo = true, targetPx = 340 } = {}) {
  if (!canvas || !Array.isArray(rows) || rows.length === 0) return;
  const size = rows.length;
  const scale = Math.max(2, Math.floor(targetPx / (size + 8)));
  const innerPx = size * scale;
  canvas.width = (size + 8) * scale;
  canvas.height = canvas.width;
  const pen = canvas.getContext('2d');
  if (!pen) return;
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.fillStyle = '#000';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      if (row[x] === '1') pen.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
    }
  });
  // Dense Level-L V20–40 offline encrypted QRs stay logo-free so every module survives.
  if (!withLogo || rows.length > 65) return;
  const badgeSize = Math.max(24, Math.round(innerPx * 0.19));
  const pad = Math.max(4, Math.round(badgeSize * 0.18));
  const bx = Math.round(canvas.width / 2 - badgeSize / 2);
  const by = Math.round(canvas.height / 2 - badgeSize / 2);
  try {
    roundedRect(pen, bx - pad, by - pad, badgeSize + pad * 2, badgeSize + pad * 2,
      Math.round(badgeSize * 0.26));
    pen.fillStyle = '#fff';
    pen.fill();
    drawPharmasoinsMark(pen, bx, by, badgeSize);
  } catch {
    // A minimal context keeps the plain QR rather than failing the receipt.
  }
}

export function downloadQrPng(canvas, fileName = 'pharmasoins-qr.png', meta = {}) {
  if (!canvas || typeof canvas.toDataURL !== 'function') return;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
  const card = document.createElement('canvas');
  if (!card || typeof card.getContext !== 'function') return;
  card.width = 680;
  card.height = 920;
  const pen = card.getContext('2d');
  if (!pen) return;
  const copy = handoffCopy(meta.locale || document.documentElement?.lang || 'fr');
  const width = card.width;
  const height = card.height;

  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, width, height);
  pen.save();
  roundedRect(pen, 0, 0, width, height, 24);
  pen.clip();
  let accent = '#086b65';
  try {
    const gradient = pen.createLinearGradient(0, 0, width, 0);
    gradient.addColorStop(0, '#086b65');
    gradient.addColorStop(0.52, '#156784');
    gradient.addColorStop(1, '#2459a2');
    accent = gradient;
  } catch {
    // Plain brand colour fallback for a minimal context.
  }
  pen.fillStyle = accent;
  pen.fillRect(0, 0, width, 10);
  pen.restore();
  roundedRect(pen, 0.5, 0.5, width - 1, height - 1, 24);
  pen.strokeStyle = '#d8e2e8';
  pen.lineWidth = 1;
  pen.stroke();

  try {
    drawPharmasoinsMark(pen, 48, 40, 48);
  } catch {
    // Keep the card usable if the context lacks gradient support.
  }
  const headerName = String(meta?.pharmacyName || meta?.headerTitle || '').trim();
  const displayHeader = headerName || 'Pharmasoins.ca';
  const headerFontSize = displayHeader.length > 26 ? 22 : displayHeader.length > 18 ? 26 : 30;
  pen.textAlign = 'left';
  pen.textBaseline = 'alphabetic';
  pen.fillStyle = '#192f40';
  pen.font = `700 ${headerFontSize}px ${FONT}`;
  const maxHeaderWidth = width - 140;
  let clippedHeader = displayHeader;
  if (typeof pen.measureText === 'function' && pen.measureText(clippedHeader).width > maxHeaderWidth) {
    while (clippedHeader.length > 3 && pen.measureText(`${clippedHeader}…`).width > maxHeaderWidth) {
      clippedHeader = clippedHeader.slice(0, -1);
    }
    clippedHeader = `${clippedHeader.trimEnd()}…`;
  }
  pen.fillText(clippedHeader, 112, 66);
  pen.fillStyle = '#526575';
  pen.font = `500 17px ${FONT}`;
  const subParts = [copy.qrCardSub, String(meta?.phone ?? '').trim()].filter(Boolean);
  pen.fillText(subParts.join(' · '), 112, 92);

  const cardTitle = String(meta?.title ?? '').trim() || copy.qrCardTitle;
  let titleSize = cardTitle.length > 36 ? 21 : cardTitle.length > 26 ? 24 : 27;
  pen.fillStyle = '#192f40';
  pen.font = `600 ${titleSize}px ${FONT}`;
  while (titleSize > 16 && typeof pen.measureText === 'function' && pen.measureText(cardTitle).width > width - 96) {
    titleSize -= 1;
    pen.font = `600 ${titleSize}px ${FONT}`;
  }
  pen.fillText(cardTitle, 48, 148);

  const boxX = 140;
  const boxY = 176;
  const boxSize = 400;
  roundedRect(pen, boxX, boxY, boxSize, boxSize, 20);
  pen.fillStyle = '#f8fafc';
  pen.fill();
  pen.strokeStyle = '#d8e2e8';
  pen.lineWidth = 2;
  pen.stroke();

  let source = canvas;
  const inset = 22;
  const inner = boxSize - inset * 2;
  if (Array.isArray(meta.matrix) && meta.matrix.length) {
    const temp = document.createElement('canvas');
    if (temp && typeof temp.getContext === 'function') {
      try {
        drawHandoff(temp, meta.matrix, { withLogo: meta.withLogo !== false, targetPx: inner });
        source = temp;
      } catch {
        source = canvas;
      }
    }
  }
  try {
    pen.imageSmoothingEnabled = false;
    const sourceWidth = Number(source?.width) || inner;
    const sourceHeight = Number(source?.height) || inner;
    const side = Math.min(inner, sourceWidth, sourceHeight);
    pen.drawImage(source, boxX + (boxSize - side) / 2, boxY + (boxSize - side) / 2, side, side);
  } catch {
    // An empty or detached canvas leaves the framed card without a QR rather than throwing.
  }

  let y = boxY + boxSize + 34;
  // The access code must never be baked into a downloadable image: the QR alone is useless
  // without it (PSQ1 offline brute-force mitigation), so print a neutral reminder instead.
  const hasPinSecret = meta.hasPinSecret === true || Boolean(String(meta.pin ?? '').trim());
  if (hasPinSecret) {
    const locale = String(meta.locale || document.documentElement?.lang || 'fr').toLowerCase();
    const reminder = locale.startsWith('fr') || !locale
      ? 'Code d’accès requis séparément (non inclus sur cette image).'
      : 'Access code required separately (not included on this image).';
    pen.textAlign = 'center';
    pen.fillStyle = '#192f40';
    pen.font = `600 18px ${FONT}`;
    for (const line of wrapText(pen, reminder, width - 96)) {
      pen.fillText(line, width / 2, y);
      y += 24;
    }
    y += 6;
  }
  const expiry = String(meta.expiryText ?? '').trim();
  if (expiry) {
    pen.textAlign = 'center';
    pen.fillStyle = '#086b65';
    pen.font = `600 18px ${FONT}`;
    for (const line of wrapText(pen, expiry, width - 96)) {
      pen.fillText(line, width / 2, y);
      y += 24;
    }
    y += 6;
  }

  const directiveX = 48;
  const directiveWidth = width - 96;
  const padding = 20;
  const lineHeight = 25;
  pen.font = `500 18px ${FONT}`;
  const customSteps = Array.isArray(meta?.steps)
    ? meta.steps.map((s) => String(s ?? '').trim()).filter(Boolean)
    : [];
  const rawSteps = customSteps.length
    ? customSteps.map((line, i) => (/^\d+\./.test(line) ? line : `${i + 1}. ${line}`))
    : [copy.qrCardStep1, copy.qrCardStep2];
  const directives = rawSteps.flatMap((line) => wrapText(pen, line, directiveWidth - padding * 2));
  const directiveHeight = padding * 2 + directives.length * lineHeight;
  const directiveY = Math.min(y, 816 - directiveHeight);
  roundedRect(pen, directiveX, directiveY, directiveWidth, directiveHeight, 14);
  pen.fillStyle = '#f2f7f9';
  pen.fill();
  pen.strokeStyle = '#d8e2e8';
  pen.lineWidth = 1;
  pen.stroke();
  pen.fillStyle = '#192f40';
  pen.font = `500 18px ${FONT}`;
  pen.textAlign = 'left';
  let lineY = directiveY + padding + 18;
  for (const line of directives) {
    pen.fillText(line, directiveX + padding, lineY);
    lineY += lineHeight;
  }

  pen.fillStyle = '#526575';
  pen.font = `500 16px ${FONT}`;
  pen.textAlign = 'left';
  pen.fillText('pharmasoins.ca', 48, 872);
  pen.textAlign = 'right';
  pen.fillText(String(meta?.emergency ?? '').trim() || copy.qrCardEmergency, width - 48, 872);

  const link = document.createElement('a');
  link.href = card.toDataURL('image/png');
  link.download = fileName;
  if (document.body?.append) document.body.append(link);
  if (typeof link.click === 'function') link.click();
  link.remove?.();
}

export function closedHandoff() {
  $('closed-title').textContent = text().title;
  $('closed-message').textContent = text().closed;
  for (const section of document.querySelectorAll('main .step-card')) section.hidden = section.id !== 'view-closed';
  $('view-closed').hidden = false;
  document.title = text().title + ' — Pharmasoins';
}

export function bindHandoff({
  getForm, showReceipt, editCaseId, getEditCaseId, validateBeforeSubmit,
  customSubmit = null, offlineMode = null, getDirectPharmacy = null,
}) {
  let listed = false;
  let loading = false;
  let busy = false;
  let callbackOpen = false;
  let previousPayload;
  let attempt;
  let receipt;
  let backupQrVisible = false;
  let resumeUrl = '';
  let failed = false;
  let customFailure = '';
  let pharmacies = [];
  const selection = $('callback-pharmacy');
  const currentEdit = () => (typeof getEditCaseId === 'function' ? getEditCaseId() : editCaseId);
  const directPharmacy = () => (offlineMode || currentEdit() || typeof getDirectPharmacy !== 'function' ? null : getDirectPharmacy());
  const callbackAvailable = () => !offlineMode && !currentEdit() && !directPharmacy() && listed && pharmacies.length > 0;
  const chosen = () => (callbackAvailable() && callbackOpen ? selection.value : '');
  const duringSubmit = ['stage-back', 'storage-consent', 'patient-privacy-consent', 'handoff-submit',
    'handoff-callback-btn', 'callback-confirm-submit', 'callback-pharmacy'];

  function paint() {
    const copy = text();
    const locale = document.documentElement.lang;
    const followup = followupCopy(locale);
    const offline = Boolean(offlineMode);
    const directOffline = offlineMode === 'kiosk-lan' || offlineMode === 'kiosk-folder';
    const labels = {
      'form-title': 'title', 'consultation-intro': 'intro',
      'storage-label': 'storage', 'privacy-link': 'privacy',
      'handoff-callback-btn': 'callback',
      'callback-confirm-submit': 'callbackConfirm',
    };
    for (const [id, key] of Object.entries(labels)) {
      if ($(id)) $(id).textContent = copy[key] ?? '';
    }
    const direct = directPharmacy();
    const consentLang = PRIVACY_CONSENT_COPY[locale]
      ? locale
      : (PRIVACY_CONSENT_COPY[String(locale || '').split('-')[0]] ? String(locale || '').split('-')[0] : 'fr');
    const privacyCopy = PRIVACY_CONSENT_COPY[consentLang];
    if ($('patient-privacy-consent-title')) $('patient-privacy-consent-title').textContent = privacyCopy.title;
    if ($('patient-privacy-consent-summary')) $('patient-privacy-consent-summary').textContent = privacyCopy.summaryLine;
    if ($('patient-privacy-consent-toggle')) {
      const isOpen = Boolean($('patient-privacy-consent-details')?.open);
      $('patient-privacy-consent-toggle').textContent = isOpen ? privacyCopy.toggleClose : privacyCopy.toggleOpen;
    }
    if ($('patient-privacy-consent-purpose')) $('patient-privacy-consent-purpose').textContent = privacyCopy.purpose;
    if ($('patient-privacy-consent-storage')) $('patient-privacy-consent-storage').textContent = privacyCopy.storage;
    if ($('patient-privacy-consent-remote')) $('patient-privacy-consent-remote').textContent = privacyCopy.remote;
    if ($('patient-privacy-consent-rights')) {
      const rightsLink = document.createElement('a');
      rightsLink.href = 'mailto:confidentialite@pharmasoins.ca';
      rightsLink.textContent = 'confidentialite@pharmasoins.ca';
      $('patient-privacy-consent-rights').replaceChildren(
        document.createTextNode(privacyCopy.rightsPrefix),
        rightsLink,
        document.createTextNode(privacyCopy.rightsSuffix),
      );
    }
    if ($('patient-privacy-consent-label')) $('patient-privacy-consent-label').textContent = privacyCopy.label;
    const privacyChecked = Boolean($('patient-privacy-consent')?.checked);
    if (privacyChecked && $('patient-privacy-consent-error')) {
      $('patient-privacy-consent-error').hidden = true;
      $('patient-privacy-consent-error').textContent = '';
    }
    const storageEl = $('storage-consent');
    const consentChecked = storageEl ? (storageEl.checked && privacyChecked) : privacyChecked;
    if (!callbackAvailable()) callbackOpen = false;
    if (busy) {
      $('handoff-submit').textContent = extraText(locale).sending;
      $('handoff-submit').setAttribute('aria-busy', 'true');
    } else {
      $('handoff-submit')?.removeAttribute?.('aria-busy');
      if (offline) {
        $('handoff-submit').textContent = directOffline ? 'Envoyer à la pharmacie' : copy.create;
      } else if (direct?.id) {
        $('handoff-submit').textContent = locale === 'en'
          ? `Send directly to ${direct.name || 'the pharmacy'}`
          : `Envoyer directement à ${direct.name || 'la pharmacie'}`;
      } else {
        $('handoff-submit').textContent = callbackAvailable() ? copy.visit : copy.create;
      }
    }
    $('handoff-callback-btn').hidden = !callbackAvailable();
    $('form-error').textContent = failed ? (customFailure || copy.createFailed) : '';
    if (!offline && !direct?.id) {
      $('callback-picker').hidden = !callbackOpen;
      $('callback-picker').setAttribute('aria-busy', String(loading));
      $('callback-message').textContent = listed && pharmacies.length === 0 ? copy.empty : '';
      $('callback-select-field').hidden = pharmacies.length === 0;
      $('callback-select-label').textContent = followup.pickPharmacy;
      if (selection.options.length) selection.options[0].textContent = followup.pickPrompt;
    } else {
      $('callback-picker').hidden = true;
    }
    $('callback-confirm-submit').hidden = !callbackOpen || !callbackAvailable();
    const sendDisabled = busy || !consentChecked;
    $('handoff-submit').disabled = sendDisabled;
    $('handoff-callback-btn').disabled = sendDisabled;
    $('callback-confirm-submit').disabled = sendDisabled || loading || !chosen();
    if (receipt) {
      if ($('handoff-pin-box')) $('handoff-pin-box').hidden = true;
      if ($('kiosk-sent-box')) $('kiosk-sent-box').hidden = true;
      if ($('direct-sent-box')) $('direct-sent-box').hidden = true;
      if ($('direct-backup-qr-toggle')) $('direct-backup-qr-toggle').hidden = true;
      if ($('kiosk-qr-actions')) $('kiosk-qr-actions').hidden = true;
      if ($('handoff-link-row')) $('handoff-link-row').hidden = false;
      if (receipt.kind === 'vault-inbox-direct') {
        const extra = extraText(locale);
        $('handoff-heading').textContent = extra.directSentHeading;
        $('callback-receipt').hidden = true;
        $('callback-unscheduled').hidden = true;
        $('receipt-fallback').hidden = true;
        $('handoff-updated').hidden = true;
        if ($('handoff-email-box')) $('handoff-email-box').hidden = true;
        if ($('receipt-patient-actions')) $('receipt-patient-actions').hidden = true;
        if ($('direct-sent-title')) $('direct-sent-title').textContent = extra.directSentHeading;
        if ($('direct-sent-box')) {
          $('direct-sent-box').hidden = false;
          if ($('direct-sent-note')) {
            $('direct-sent-note').textContent = extra.directSentNote
              .replace('{pharmacy}', receipt.pharmacyName || extra.defaultPharmacy);
          }
          if ($('direct-sent-code')) {
            $('direct-sent-code').textContent = receipt.caseCode
              ? extra.directSentCode.replace('{code}', receipt.caseCode)
              : '';
          }
        }
        resumeUrl = publicStatusResumeUrl(receipt);
        if ($('direct-track-box')) $('direct-track-box').hidden = !resumeUrl;
        if ($('direct-track-status')) $('direct-track-status').textContent = '';
        if (resumeUrl) {
          const en = locale === 'en';
          if ($('direct-track-open')) {
            $('direct-track-open').textContent = en ? 'Track my request' : 'Suivre ma demande';
            $('direct-track-open').dataset.resumeUrl = resumeUrl;
          }
          if ($('direct-track-copy')) $('direct-track-copy').textContent = en ? 'Copy tracking link' : 'Copier le lien de suivi';
        }
        const toggleBtn = $('direct-backup-qr-toggle');
        if (toggleBtn && (receipt.matrix || typeof receipt.buildQrMatrix === 'function')) {
          toggleBtn.hidden = false;
          toggleBtn.textContent = backupQrVisible && receipt.matrix ? extra.backupQrHide : extra.backupQrShow;
        }
        if (receipt.matrix) {
          $('receipt-qr-expiry').textContent = extra.vaultQrExpiry
            .replace('{pharmacy}', receipt.pharmacyName || extra.defaultPharmacy);
          $('qr-result').hidden = !backupQrVisible;
          if ($('handoff-link-row')) $('handoff-link-row').hidden = true;
          if ($('handoff-download-qr')) $('handoff-download-qr').hidden = Boolean(receipt.kioskTablet);
          if ($('handoff-copy')) $('handoff-copy').hidden = Boolean(receipt.kioskTablet);
          if ($('handoff-link-label')) $('handoff-link-label').textContent = copy.linkLabel;
          $('handoff-qr').setAttribute('aria-label', copy.qrLabel);
          $('handoff-copy').textContent = receipt.url ? copy.copyLink : extra.copyEncrypted;
          drawHandoff($('handoff-qr'), receipt.matrix, { withLogo: false });
        } else {
          $('qr-result').hidden = true;
        }
        if ($('kiosk-qr-actions')) $('kiosk-qr-actions').hidden = !receipt.kioskTablet;
      } else if (receipt.directPharmacy) {
        const dp = receipt.directPharmacy;
        const extra = extraText(locale);
        $('handoff-heading').textContent = extra.directSentHeading;
        $('qr-result').hidden = true;
        $('callback-receipt').hidden = true;
        $('callback-unscheduled').hidden = true;
        $('receipt-fallback').hidden = true;
        $('handoff-updated').hidden = true;
        if ($('direct-sent-title')) $('direct-sent-title').textContent = extra.directSentHeading;
        if ($('direct-sent-box')) {
          $('direct-sent-box').hidden = false;
          if ($('direct-sent-note')) {
            const pharm = `${dp.name}${dp.address ? ` (${dp.address})` : ''}`;
            $('direct-sent-note').textContent = extra.directSentNote.replace('{pharmacy}', pharm);
          }
          if ($('direct-sent-code')) {
            $('direct-sent-code').textContent = receipt.caseCode
              ? extra.directSentCode.replace('{code}', receipt.caseCode)
              : '';
          }
        }
      } else if (receipt.kind === 'kiosk-direct') {
        const extra = extraText(locale);
        $('handoff-heading').textContent = receipt.heading || extra.directSentHeading;
        $('qr-result').hidden = true;
        $('callback-receipt').hidden = true;
        $('callback-unscheduled').hidden = true;
        $('handoff-updated').hidden = true;
        if ($('handoff-email-box')) $('handoff-email-box').hidden = Boolean(receipt.kioskTablet);
        if ($('receipt-patient-actions')) $('receipt-patient-actions').hidden = true;
        if ($('kiosk-sent-box')) $('kiosk-sent-box').hidden = false;
      } else if (receipt.kind === 'pin-qr' || receipt.kind === 'vault-qr') {
        const extra = extraText(locale);
        $('handoff-heading').textContent = receipt.kind === 'pin-qr'
          ? extra.pinQrHeading
          : extra.vaultQrHeading;
        $('callback-receipt').hidden = true;
        $('callback-unscheduled').hidden = true;
        $('receipt-fallback').hidden = true;
        $('handoff-updated').hidden = true;
        if ($('handoff-email-box')) $('handoff-email-box').hidden = Boolean(receipt.kioskTablet);
        if ($('receipt-patient-actions')) $('receipt-patient-actions').hidden = true;
        $('receipt-qr-expiry').textContent = receipt.kind === 'pin-qr'
          ? extra.pinQrExpiry
          : extra.vaultQrExpiry.replace('{pharmacy}', receipt.pharmacyName || extra.defaultPharmacy);
        $('qr-result').hidden = false;
        if ($('handoff-pin-box')) $('handoff-pin-box').hidden = receipt.kind !== 'pin-qr';
        if (receipt.kind === 'pin-qr' && $('handoff-pin-code')) {
          $('handoff-pin-code').textContent = formatHandoffPin(receipt.pin);
        }
        if ($('handoff-pin-copy')) {
          $('handoff-pin-copy').hidden = receipt.kind !== 'pin-qr' || !receipt.pin;
          $('handoff-pin-copy').textContent = document.documentElement?.lang === 'en' ? 'Copy code' : 'Copier le code';
        }
        if ($('kiosk-qr-actions')) $('kiosk-qr-actions').hidden = !(receipt.kind === 'vault-qr' && receipt.kioskTablet);
        if ($('handoff-download-qr')) $('handoff-download-qr').hidden = Boolean(receipt.kioskTablet);
        if ($('handoff-copy')) $('handoff-copy').hidden = Boolean(receipt.kioskTablet);
        if ($('handoff-link-row')) $('handoff-link-row').hidden = true;
        if ($('handoff-link-label')) $('handoff-link-label').textContent = copy.linkLabel;
        $('handoff-qr').setAttribute('aria-label', copy.qrLabel);
        $('handoff-copy').textContent = receipt.url ? copy.copyLink : extra.copyEncrypted;
        drawHandoff($('handoff-qr'), receipt.matrix, { withLogo: false });
      } else {
        const callback = receipt.callback;
        $('handoff-updated').textContent = currentEdit() ? copy.updated : '';
        $('handoff-updated').hidden = !currentEdit();
        $('handoff-heading').textContent = callback ? followup.callbackRequested : copy.show;
        $('callback-receipt').hidden = $('callback-unscheduled').hidden = $('receipt-fallback').hidden = !callback;
        if (callback) $('callback-receipt').textContent = followup.callbackReceipt.replace('{pharmacy}', callback.name + ' · ' + callback.address);
        $('callback-unscheduled').textContent = followup.notScheduled;
        $('receipt-fallback').textContent = followup.qrFallback;
        $('receipt-qr-expiry').textContent = followup.qrUntil + ' ' + followupDate(receipt.expiresAt, locale);
        $('qr-result').hidden = false;
        $('handoff-qr').setAttribute('aria-label', copy.qrLabel);
        if ($('handoff-download-qr')) $('handoff-download-qr').hidden = false;
        if ($('handoff-copy')) $('handoff-copy').hidden = false;
        if ($('handoff-link-label')) $('handoff-link-label').textContent = copy.linkLabel;
        const safeUrl = safeHref(receipt.url);
        if (safeUrl) $('handoff-link').href = safeUrl;
        else $('handoff-link').removeAttribute('href');
        $('handoff-link').textContent = safeUrl || String(receipt.url ?? '');
        $('handoff-copy').textContent = copy.copyLink;
        drawHandoff($('handoff-qr'), receipt.matrix);
      }
    }
  }

  function reset() {
    receipt = undefined;
    backupQrVisible = false;
    resumeUrl = '';
    previousPayload = undefined;
    attempt = undefined;
    failed = false;
    customFailure = '';
    busy = false;
    callbackOpen = false;
    listed = false;
    loading = false;
    pharmacies = [];
    if ($('callback-picker')) $('callback-picker').hidden = true;
    if ($('callback-message')) $('callback-message').textContent = '';
    if ($('storage-consent')) $('storage-consent').checked = false;
    if ($('patient-privacy-consent')) $('patient-privacy-consent').checked = false;
    if ($('patient-privacy-consent-error')) {
      $('patient-privacy-consent-error').hidden = true;
      $('patient-privacy-consent-error').textContent = '';
    }
    if (selection) selection.value = '';
    $('form-error').hidden = true;
    $('qr-result').hidden = true;
    if ($('handoff-pin-box')) $('handoff-pin-box').hidden = true;
    if ($('handoff-tracking-card')) $('handoff-tracking-card').hidden = true;
    if ($('handoff-email-box')) $('handoff-email-box').hidden = true;
    if ($('kiosk-sent-box')) $('kiosk-sent-box').hidden = true;
    if ($('direct-sent-box')) $('direct-sent-box').hidden = true;
    if ($('direct-track-box')) $('direct-track-box').hidden = true;
    if ($('direct-track-status')) $('direct-track-status').textContent = '';
    if ($('direct-track-open')) delete $('direct-track-open').dataset.resumeUrl;
    if ($('direct-backup-qr-toggle')) $('direct-backup-qr-toggle').hidden = true;
    if ($('kiosk-qr-actions')) $('kiosk-qr-actions').hidden = true;
    if ($('handoff-download-qr')) $('handoff-download-qr').hidden = true;
    if ($('handoff-copy')) $('handoff-copy').hidden = false;
    if ($('handoff-copy-result')) $('handoff-copy-result').textContent = '';
    paint();
  }

  async function loadDirectory({ force = false } = {}) {
    if (offlineMode || currentEdit() || directPharmacy() || loading || (listed && !force)) return;
    loading = true;
    paint();
    const result = await handoffFetch('directory', undefined, { timeoutMs: 3000 });
    const nextPharmacies = result.ok && Array.isArray(result.pharmacies) ? result.pharmacies : [];
    const prevValue = selection.value;
    pharmacies = nextPharmacies;
    selection.replaceChildren(new Option('', ''), ...pharmacies.map(({ id, name, address }) => new Option(name + ' · ' + address, id)));
    const presetPharmacy = new URLSearchParams(location.search).get('pharmacy');
    if (prevValue && pharmacies.some((entry) => entry.id === prevValue)) {
      selection.value = prevValue;
    } else if (presetPharmacy && pharmacies.some((entry) => entry.id === presetPharmacy)) {
      selection.value = presetPharmacy;
    } else {
      selection.value = '';
    }
    if (pharmacies.length === 0) callbackOpen = false;
    listed = true;
    loading = false;
    paint();
  }

  async function submit(mode = 'visit') {
    const storageEl = $('storage-consent');
    if (busy || receipt || (storageEl && !storageEl.checked)) return;
    if (!$('patient-privacy-consent')?.checked) {
      const privacyCopy = PRIVACY_CONSENT_COPY[document.documentElement.lang === 'en' ? 'en' : 'fr'];
      const error = $('patient-privacy-consent-error');
      if (error) {
        error.textContent = privacyCopy.error;
        error.hidden = false;
      }
      $('patient-privacy-consent')?.focus?.();
      return;
    }
    if (mode === 'callback' && !chosen()) return;
    if (validateBeforeSubmit && !validateBeforeSubmit()) return;
    const editId = currentEdit();
    const form = {
      ...getForm(),
      storageConsent: true,
      privacyConsent: {
        accepted: true,
        version: PATIENT_CONSENT_VERSION,
        acceptedAt: new Date().toISOString(),
      },
    };
    const direct = directPharmacy();
    if (mode === 'visit' && direct?.id && !editId) form.targetPharmacy = direct.id;
    else if (mode === 'callback' && chosen()) form.callbackPharmacy = chosen();
    const snapshot = JSON.stringify(form);
    if (snapshot !== previousPayload) {
      attempt = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, '0')).join('');
      previousPayload = snapshot;
    }
    busy = true;
    failed = false;
    customFailure = '';
    $('form-error').hidden = true;
    for (const id of duringSubmit) {
      if ($(id)) $(id).disabled = true;
    }
    paint();
    const result = typeof customSubmit === 'function'
      ? await customSubmit(form).catch((err) => ({ ok: false, message: err?.message }))
      : (navigator.locks ? await navigator.locks.request('pharmasoins-consultation-owner', async () => {
        const session = await handoffFetch('session', {});
        if (!session.ok) return session;
        return editId
          ? handoffFetch('edit', { ...form, caseId: editId, attempt })
          : handoffFetch('requests', { ...form, attempt });
      }).catch(() => ({ ok: false })) : { ok: false });
    busy = false;
    for (const id of duringSubmit) {
      if ($(id)) $(id).disabled = false;
    }
    if (result?.ok) {
      receipt = result;
      backupQrVisible = false;
      previousPayload = undefined;
      attempt = undefined;
      paint();
      showReceipt(receipt, form);
      return;
    } else {
      failed = true;
      customFailure = result?.message || '';
      $('form-error').hidden = false;
    }
    paint();
  }

  $('storage-consent')?.addEventListener('change', () => {
    if (!$('storage-consent').checked) callbackOpen = false;
    paint();
    void loadDirectory();
  });
  $('patient-privacy-consent')?.addEventListener('change', () => {
    if (!$('patient-privacy-consent').checked) callbackOpen = false;
    paint();
    void loadDirectory();
  });
  $('patient-privacy-consent-details')?.addEventListener('toggle', () => paint());
  selection.addEventListener('change', () => paint());
  $('handoff-submit').addEventListener('click', () => void submit('visit'));
  $('handoff-callback-btn').addEventListener('click', () => {
    callbackOpen = true;
    paint();
    void loadDirectory();
  });
  $('callback-confirm-submit').addEventListener('click', () => void submit('callback'));
  $('handoff-download-qr')?.addEventListener('click', async () => {
    const currentReceipt = receipt;
    const isVaultQr = currentReceipt?.kind === 'vault-qr' || currentReceipt?.kind === 'vault-inbox-direct';
    if (isVaultQr && !currentReceipt?.matrix && typeof currentReceipt?.buildQrMatrix === 'function') {
      try {
        currentReceipt.matrix = await currentReceipt.buildQrMatrix();
      } catch {
        return;
      }
      if (receipt !== currentReceipt) return;
      if (currentReceipt.matrix) {
        drawHandoff($('handoff-qr'), currentReceipt.matrix, { withLogo: false });
      }
    }
    const fileName = isVaultQr ? 'pharmasoins-comptoir-qr.png' : 'pharmasoins-demande-qr.png';
    downloadQrPng($('handoff-qr'), fileName, {
      matrix: currentReceipt?.matrix,
      withLogo: currentReceipt?.kind !== 'pin-qr' && !isVaultQr,
      locale: document.documentElement.lang,
      expiryText: $('receipt-qr-expiry')?.textContent || '',
      hasPinSecret: currentReceipt?.kind === 'pin-qr',
    });
  });
  $('direct-backup-qr-toggle')?.addEventListener('click', async () => {
    const toggle = $('direct-backup-qr-toggle');
    const currentReceipt = receipt;
    if (!backupQrVisible && !currentReceipt?.matrix && typeof currentReceipt?.buildQrMatrix === 'function') {
      toggle.disabled = true;
      toggle.setAttribute('aria-busy', 'true');
      try {
        currentReceipt.matrix = await currentReceipt.buildQrMatrix();
      } catch {
        return;
      } finally {
        toggle.disabled = false;
        toggle.removeAttribute('aria-busy');
      }
      if (receipt !== currentReceipt) return;
    }
    backupQrVisible = !backupQrVisible;
    paint();
  });
  $('handoff-copy').addEventListener('click', async () => {
    try {
      const copyTarget = receipt?.url ?? receipt?.payload ?? '';
      await navigator.clipboard.writeText(copyTarget);
      $('handoff-copy-result').textContent = receipt?.url
        ? text().copied
        : extraText(document.documentElement.lang).copiedEncrypted;
    } catch {
      $('handoff-link').focus();
    }
  });
  $('handoff-pin-copy')?.addEventListener('click', async () => {
    const code = formatHandoffPin(receipt?.pin);
    if (!code) return;
    const en = document.documentElement?.lang === 'en';
    try {
      await navigator.clipboard.writeText(code);
      $('handoff-copy-result').textContent = en ? 'Code copied.' : 'Code copié.';
    } catch {
      $('handoff-copy-result').textContent = en ? 'Copy failed.' : 'Copie impossible.';
    }
  });
  $('direct-track-open')?.addEventListener('click', () => {
    const targetUrl = $('direct-track-open')?.dataset?.resumeUrl || resumeUrl;
    if (targetUrl) location.href = targetUrl;
  });
  $('direct-track-copy')?.addEventListener('click', async () => {
    const targetUrl = $('direct-track-open')?.dataset?.resumeUrl || resumeUrl;
    if (!targetUrl) return;
    const en = document.documentElement?.lang === 'en';
    try {
      await navigator.clipboard.writeText(targetUrl);
      $('direct-track-status').textContent = en ? 'Tracking link copied.' : 'Lien de suivi copié.';
    } catch {
      $('direct-track-status').textContent = en ? 'Copy failed.' : 'Copie impossible.';
    }
  });
  const hasDirectParam = /^[a-z0-9][a-z0-9-]{0,62}$/.test(new URLSearchParams(location.search).get('pharmacy')?.trim() || '');
  if (!offlineMode && !currentEdit() && !directPharmacy() && !hasDirectParam) {
    void loadDirectory();
  }
  return { paint, reset, refreshDirectory: () => loadDirectory({ force: true }) };
}
