import { Box, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';

import classes from './PageHeader.module.css';

export function PageHeader({
    title,
    description,
    children,
}: {
    title: string;
    description: ReactNode;
    children: ReactNode;
}) {
    return (
        <Box className={classes.header}>
            <Stack gap={4} miw={0}>
                <Title order={3}>{title}</Title>
                <Text size='sm' c='dimmed'>
                    {description}
                </Text>
            </Stack>
            {children}
        </Box>
    );
}
