/** wa.me link for staff to send from their own WhatsApp (no API, no cost). 10-digit Indian mobiles get +91. */
export function waLink(phone: string, text: string) {
  const digits = phone.replace(/\D/g, "");
  return `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}?text=${encodeURIComponent(text)}`;
}
