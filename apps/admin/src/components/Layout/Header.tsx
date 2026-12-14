import {
    Burger,
    Badge,
    Indicator,
    Avatar,
    Group,
    Menu,
    Stack,
    Text,
    UnstyledButton,
    useComputedColorScheme,
    useMantineColorScheme,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { MdArrowOutward, MdDarkMode, MdLightMode, MdLogout, MdSettings, MdPersonAdd } from 'react-icons/md';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { authClient, useSession } from '@/lib/auth';
import { reportClientError } from '@/lib/clientError';
import { getPendingPppoeSignups, type PendingPppoeSignup } from '@/lib/api';
import { useAutoRefresh } from '@/lib/autoRefresh';

interface HeaderProps {
    opened: boolean;
    onMenuClick: () => void;
}

export function Header({ opened, onMenuClick }: HeaderProps) {
    const { data: session } = useSession();
    const [signups, setSignups] = useState<PendingPppoeSignup[]>([]);
    const [signupLoadError, setSignupLoadError] = useState(false);
    const refreshSignups = useCallback(async () => {
        const result = await getPendingPppoeSignups();
        setSignupLoadError(!result.success);
        if (result.success && result.data) setSignups(result.data);
    }, []);
    useEffect(() => {
        void refreshSignups();
        const refresh = () => { void refreshSignups(); };
        window.addEventListener('pppoe-signups-changed', refresh);
        return () => window.removeEventListener('pppoe-signups-changed', refresh);
    }, [refreshSignups]);
    useAutoRefresh(() => void refreshSignups());
    const navigate = useNavigate();
    const { setColorScheme } = useMantineColorScheme();
    const colorScheme = useComputedColorScheme('light');

    const name = session?.user.name ?? 'Admin';
    const email = session?.user.email ?? '';
    const initials =
        name
            .split(' ')
            .map((part) => part[0])
            .filter(Boolean)
            .slice(0, 2)
            .join('')
            .toUpperCase() || 'A';

    async function signOut() {
        try {
            const { error } = await authClient.signOut();
            if (error) {
                notifications.show({
                    color: 'red',
                    message: error.message || 'Could not sign out. Try again.',
                });
                return;
            }
            navigate('/login', { replace: true });
        } catch (error) {
            notifications.show({
                color: 'red',
                message: reportClientError(
                    error,
                    'admin sign out',
                    'Could not sign out. Try again.',
                ),
            });
        }
    }

    return (
        <Group
            h='100%'
            px={{ base: 'sm', sm: 'lg' }}
            justify='space-between'
            wrap='nowrap'
        >
            <Group gap='sm' wrap='nowrap'>
                <Burger
                    opened={opened}
                    onClick={onMenuClick}
                    hiddenFrom='md'
                    size='sm'
                    aria-label={opened ? 'Close navigation' : 'Open navigation'}
                    aria-expanded={opened}
                    aria-controls='admin-navigation'
                />
                <Text component={Link} to='/' className='admin-brand'>
                    <span className='admin-brand-mark' aria-hidden>
                        <MdArrowOutward size={22} />
                    </span>
                    radii
                    <span className='admin-brand-caption'> / admin</span>
                </Text>
            </Group>

            <Menu shadow='md' width={220} position='bottom-end' withinPortal>
                <Menu.Target>
                    <UnstyledButton
                        className='admin-account-button'
                        aria-label={`Admin account menu${signups.length > 0 ? `, ${signups.length} new user${signups.length === 1 ? '' : 's'} awaiting approval` : ''}`}
                    >
                        <Group gap='xs' wrap='nowrap'>
                            <Indicator color='red' disabled={signups.length === 0} size={10} offset={3} withBorder inline style={{ flexShrink: 0 }}>
                                <Avatar color='blue' radius='xl' size='md'>
                                    {initials}
                                </Avatar>
                            </Indicator>
                            <Stack
                                gap={0}
                                visibleFrom='sm'
                                style={{ minWidth: 0 }}
                            >
                                <Text size='sm' fw={500} lineClamp={1}>
                                    {name}
                                </Text>
                                {email && (
                                    <Text size='xs' c='dimmed' lineClamp={1}>
                                        {email}
                                    </Text>
                                )}
                            </Stack>
                        </Group>
                    </UnstyledButton>
                </Menu.Target>
                <Menu.Dropdown>
                    <Menu.Label>Admin console</Menu.Label>
                    <Menu.Item
                        component={Link}
                        to='/users'
                        leftSection={<MdPersonAdd size={16} />}
                        rightSection={signups.length > 0 ? <Badge color='red' size='sm' variant='light' aria-hidden>{signups.length}</Badge> : null}
                        aria-label={`New users, ${signups.length} pending signup request${signups.length === 1 ? '' : 's'}`}
                    >
                        New users
                    </Menu.Item>
                    {signupLoadError ? <Menu.Item onClick={() => void refreshSignups()}>Could not load notifications. Retry</Menu.Item> : null}
                    <Menu.Divider />
                    <Menu.Item
                        leftSection={<MdSettings size={16} />}
                        onClick={() => navigate('/settings')}
                    >
                        Settings
                    </Menu.Item>
                    <Menu.Item
                        leftSection={colorScheme === 'dark'
                            ? <MdLightMode size={16} />
                            : <MdDarkMode size={16} />}
                        onClick={() => setColorScheme(colorScheme === 'dark' ? 'light' : 'dark')}
                    >
                        Switch to {colorScheme === 'dark' ? 'light' : 'dark'} mode
                    </Menu.Item>
                    <Menu.Divider />
                    <Menu.Item
                        color='red'
                        leftSection={<MdLogout size={16} />}
                        onClick={signOut}
                    >
                        Sign out
                    </Menu.Item>
                </Menu.Dropdown>
            </Menu>
        </Group>
    );
}
