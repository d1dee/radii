import { Box, Button, Group, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import {
    AiOutlineCheck,
    AiOutlineClockCircle,
    AiOutlineReload,
} from 'react-icons/ai';
import { requestProvisioning } from '../../lib/api';
import {
    refreshPppoeSignupRequests,
    useNasScope,
    usePppoeAccounts,
} from '../../lib/store';
import classes from './PppoeAccountCard.module.css';

export function SignupRequestStatus({
    onUseClaim,
}: {
    onUseClaim?: () => void;
}) {
    const { signupRequests: requests } = usePppoeAccounts();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const { nasDeviceId } = useNasScope();
    const current = requests?.find(
        (request) => request.nasDeviceId === nasDeviceId,
    );
    async function submit() {
        setBusy(true);
        setError(null);
        try {
            const result = await requestProvisioning();
            if (!result.success) {
                setError(result.message);
                return;
            }
            await refreshPppoeSignupRequests();
        } catch {
            setError('Could not send your request. Try again.');
        } finally {
            setBusy(false);
        }
    }
    return (
        <Stack gap='sm' className={classes.onboarding}>
            <Group wrap='nowrap' align='flex-start' gap='sm' role='status'>
                <Box className={classes.approvalIcon} aria-hidden='true'>
                    {current?.status === 'provisioned' ? (
                        <AiOutlineCheck size={22} />
                    ) : (
                        <AiOutlineClockCircle size={22} />
                    )}
                </Box>
                <Box className={classes.approvalCopy}>
                    <Text fw={650} size='md'>
                        {current?.status === 'provisioned'
                            ? 'Service provisioned'
                            : current && nasDeviceId
                              ? 'Awaiting admin approval'
                              : !nasDeviceId
                                ? 'Registration saved'
                                : 'Request your service account'}
                    </Text>
                    <Text size='sm' c='dimmed' mt={4}>
                        {current?.status === 'provisioned'
                            ? 'Your service account will appear automatically.'
                            : current && nasDeviceId
                              ? 'Packages will be available here once your admin approves.'
                              : !nasDeviceId
                                ? "Open your admin's portal link to request service."
                                : "Send a setup request to this network's admin."}
                    </Text>
                </Box>
            </Group>
            {error ? (
                <Text size='sm' c='red' role='alert'>
                    {error}
                </Text>
            ) : null}
            {nasDeviceId && current?.status !== 'provisioned' ? (
                <Group gap='xs' className={classes.approvalActions}>
                    <Button
                        variant={current ? 'light' : 'filled'}
                        loading={busy}
                        onClick={submit}
                        leftSection={
                            current ? <AiOutlineReload size={16} /> : undefined
                        }
                    >
                        {current
                            ? 'Send request again'
                            : 'Request admin provisioning'}
                    </Button>
                    {onUseClaim ? (
                        <Button
                            variant='outline'
                            color='gray'
                            onClick={onUseClaim}
                        >
                            Use Claim Code
                        </Button>
                    ) : null}
                </Group>
            ) : null}
        </Stack>
    );
}
