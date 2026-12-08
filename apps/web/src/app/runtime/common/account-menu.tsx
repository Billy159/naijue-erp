import Avatar from '@arco-design/web-react/es/Avatar';
import Button from '@arco-design/web-react/es/Button';
import Divider from '@arco-design/web-react/es/Divider';
import Dropdown from '@arco-design/web-react/es/Dropdown';
import Menu from '@arco-design/web-react/es/Menu';
import Space from '@arco-design/web-react/es/Space';
import Typography from '@arco-design/web-react/es/Typography';
import { IconDown } from '@arco-design/web-react/icon';

export interface ReplicaAccountEmployee {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly roles?: readonly string[];
}

const roleLabel = (role: string) => ({ ADMIN: '管理员', FINANCE: '财务人员', WAREHOUSE: '仓库人员', SALESPERSON: '营业员' })[role] ?? role;

export function AccountMenuView({ employee, onChangePassword, onLogout }: { readonly employee: ReplicaAccountEmployee; readonly onChangePassword: () => void; readonly onLogout: () => void }) {
  const name = employee.name.trim();
  const roles = employee.roles && employee.roles.length > 0 ? employee.roles : [employee.role];
  const role = roles.map(roleLabel).join(' / ');
  const menu = <Menu onClickMenuItem={key => {
    if (key === 'password') onChangePassword();
    else if (key === 'logout') onLogout();
  }}>
    <Menu.ItemGroup title={<Space direction="vertical" size="mini">
      <Typography.Text bold>{name}</Typography.Text>
      <Typography.Text type="secondary">{role}</Typography.Text>
    </Space>}>
      <Divider style={{ margin: '8px 0' }} />
      <Menu.Item key="password">修改密码</Menu.Item>
      <Menu.Item key="logout"><Typography.Text type="error">退出登录</Typography.Text></Menu.Item>
    </Menu.ItemGroup>
  </Menu>;
  return <Dropdown trigger="click" position="br" triggerProps={{ escToClose: true, autoAlignPopupWidth: true }} droplist={menu}>
    <Button type="text" aria-label={`当前员工：${name} · ${role}`}>
      <Space align="center"><Avatar size={24}>{Array.from(name)[0]}</Avatar><Typography.Text>{name} · {role}</Typography.Text><IconDown /></Space>
    </Button>
  </Dropdown>;
}
