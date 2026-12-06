export const JOIN_MODES = [
  { value: 'apply', label: '写申请书，由管理团队审核' },
  { value: 'passcode', label: '输入暗号加入' },
  { value: 'open', label: '点击按钮直接加入' },
  { value: 'closed', label: '不开放加入（私人站，其他人只能看）' },
  { value: 'public_edit', label: '不开放加入（公开站，登录用户都能写）' },
];

const VALUES = new Set(JOIN_MODES.map((mode) => mode.value));
export const DEFAULT_JOIN_MODE = 'passcode';

export function normalizeJoinMode(value) {
  return VALUES.has(value) ? value : DEFAULT_JOIN_MODE;
}

export function joinModeLabel(value) {
  const mode = JOIN_MODES.find((item) => item.value === value);
  return mode?.label ?? JOIN_MODES[0].label;
}

export const ROLE_LABELS = {
  owner: '站长',
  admin: '管理员',
  editor: '编辑者',
};

export const JOIN_NOTICES = {
  bad: { text: '暗号不正确。', error: true },
  'apply-empty': { text: '请先写一段申请理由。', error: true },
  sent: { text: '申请已提交，请等待管理团队审核。', error: false },
  pending: { text: '你已经提交过申请，正在审核中。', error: false },
  closed: { text: '这个站点没有开放加入。', error: true },
  joined: { text: '已加入，现在可以编辑页面了。', error: false },
  'public-edit': { text: '这是一个公开站点，登录后可以直接编辑，无需加入。', error: false },
  member: { text: '你已经是本站成员。', error: false },
};
