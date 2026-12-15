import type { McpAccountCopy } from '@deepseek-ai/dsh-mcp-account';

const text = (en: string, zh: string) => ({ en, zh });

export const accountCopy: McpAccountCopy = {
  title: text('Parallel account', 'Parallel 账号'),
  connect: text('Connect to Parallel', '连接 Parallel'),
  activation: {
    title: text('Connect to Parallel?', '要连接 Parallel 吗？'),
    body: text(
      'Connect for research, monitors and higher account limits. Account usage can incur charges. Skip to use free tools. To select both native providers, type /parallel-setup both in a chat.',
      '连接后即可使用深度研究、监控和更高额度，可能产生费用。也可以跳过，使用免费工具。在聊天中输入 /parallel-setup both 可选择两项原生服务。'
    ),
  },
  detail: {
    disconnected: text(
      'Free tools are available. Connect for research, monitors and higher limits. Account usage may be billed.',
      '可使用免费工具。连接后即可使用深度研究、监控和更高额度，可能产生费用。'
    ),
    waitingBrowser: text(
      'Complete sign-in in your browser.',
      '请在浏览器中完成登录。'
    ),
    authorizing: text('Finishing sign-in…', '正在完成登录…'),
    connecting: text('Connecting to Parallel…', '正在连接 Parallel…'),
    connected: text(
      'Connected. Parallel calls use account credits, including selected web providers.',
      '已连接。已选择的搜索和读取服务也将消耗账号额度。'
    ),
    rejected: text(
      'Parallel rejected this connection. Reconnect to continue.',
      '连接已失效，请重新连接 Parallel。'
    ),
    scope: text(
      'Reconnect to grant the required permissions.',
      '请重新连接并授予所需权限。'
    ),
  },
  signOut: {
    title: text('Disconnect Parallel?', '要断开 Parallel 吗？'),
    body: text(
      'Remove the local grant. Existing monitors keep running until cancelled in Parallel.',
      '移除本地授权。已创建的监控将继续运行，直至您在 Parallel 中取消。'
    ),
  },
  notice: {
    connected: text('Connected to Parallel.', '已连接 Parallel。'),
    signedOut: text('Disconnected from Parallel.', '已断开 Parallel。'),
  },
};
