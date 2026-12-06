const emailAtom = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
const emailLabel = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';

export const customerFormats = {
  nationalId: /^[1-9][0-9]{10}$/,
  phone: /^[+][0-9]{8,15}$/,
  email: new RegExp(
    `^${emailAtom}(?:[.]${emailAtom})*@${emailLabel}(?:[.]${emailLabel})+$`,
  ),
  maxEmailLength: 254,
  maxEmailLocalLength: 64,
};
