import {
    Alert,
    Button,
    Card,
    Divider,
    Group,
    Modal,
    SimpleGrid,
    Stack,
    Text,
    Textarea,
    TextInput,
    ThemeIcon,
} from '@mantine/core';
import { useState } from 'react';
import { MdPersonOutline } from 'react-icons/md';
import {
    createAffiliate,
    updateAffiliate,
    type Affiliate,
} from '@/lib/accountingApi';
import classes from './Accounting.module.css';

export function AffiliateForm({
    affiliate,
    onClose,
    onSaved,
}: {
    affiliate?: Affiliate;
    onClose: () => void;
    onSaved: (affiliate: Affiliate) => void;
}) {
    const [name, setName] = useState(affiliate?.name ?? '');
    const [phone, setPhone] = useState(affiliate?.phone ?? '');
    const [notes, setNotes] = useState(affiliate?.notes ?? '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (busy) return;
        if (!name.trim() || name.trim().length > 200) {
            setError('Enter an affiliate name of 1 to 200 characters.');
            return;
        }
        if (phone.trim() && !/^\+?[\d ()-]{5,39}$/.test(phone.trim())) {
            setError('Enter a valid contact phone number.');
            return;
        }
        if (notes.length > 4000) {
            setError('Notes must be 4000 characters or fewer.');
            return;
        }
        setBusy(true);
        setError('');
        const input = {
            name: name.trim(),
            phone: phone.trim(),
            notes: notes.trim(),
        };
        const result = affiliate
            ? await updateAffiliate(affiliate.id, input)
            : await createAffiliate(input);
        setBusy(false);
        if (!result.success || !result.data) {
            setError(
                result.success
                    ? 'The server returned no affiliate.'
                    : result.message,
            );
            return;
        }
        onSaved(result.data);
    }
    return (
        <Modal
            opened
            onClose={() => !busy && onClose()}
            title={
                <Group gap='sm' wrap='nowrap'>
                    <ThemeIcon
                        size={38}
                        radius='md'
                        variant='light'
                        color='blue'
                    >
                        <MdPersonOutline size={22} aria-hidden />
                    </ThemeIcon>
                    <Stack gap={2}>
                        <Text fw={600}>
                            {affiliate ? 'Edit affiliate' : 'Create affiliate'}
                        </Text>
                        <Text size='xs' c='dimmed'>
                            Manage contact details and internal notes
                        </Text>
                    </Stack>
                </Group>
            }
            size='lg'
            closeOnClickOutside={!busy}
            closeOnEscape={!busy}
        >
            <form onSubmit={submit}>
                <Stack>
                    {error && (
                        <Alert color='red' role='alert'>
                            {error}
                        </Alert>
                    )}
                    <Card withBorder radius='md' padding='md'>
                        <Stack gap='md'>
                            <Text size='sm' fw={600}>
                                Contact details
                            </Text>
                            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing='md'>
                                <TextInput
                                    label='Affiliate name'
                                    required
                                    maxLength={200}
                                    value={name}
                                    onChange={(event) =>
                                        setName(event.currentTarget.value)
                                    }
                                    disabled={busy}
                                />
                                <TextInput
                                    label='Contact phone'
                                    type='tel'
                                    maxLength={40}
                                    value={phone}
                                    onChange={(event) =>
                                        setPhone(event.currentTarget.value)
                                    }
                                    disabled={busy}
                                />
                            </SimpleGrid>
                            <Text size='xs' c='dimmed'>
                                The phone number is for contact only. Changing
                                it does not change the payout destination or
                                initiate a payout.
                            </Text>
                        </Stack>
                    </Card>
                    <Card withBorder radius='md' padding='md'>
                        <Textarea
                            label='Internal notes'
                            description='Optional context for your team.'
                            descriptionProps={{ mb: 'xs' }}
                            autosize
                            minRows={3}
                            maxRows={8}
                            maxLength={4000}
                            value={notes}
                            onChange={(event) =>
                                setNotes(event.currentTarget.value)
                            }
                            disabled={busy}
                        />
                    </Card>
                    <Divider />
                    <Group
                        justify='flex-end'
                        className={classes.approvalActions}
                    >
                        <Button
                            variant='default'
                            onClick={onClose}
                            disabled={busy}
                        >
                            Cancel
                        </Button>
                        <Button type='submit' loading={busy}>
                            {affiliate ? 'Save affiliate' : 'Create affiliate'}
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}
