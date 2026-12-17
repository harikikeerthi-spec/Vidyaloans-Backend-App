import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function seedForum() {
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PRODUCTION_SEED !== 'true') {
        throw new Error('Refusing to run seed-forum.ts in production without ALLOW_PRODUCTION_SEED=true.');
    }

    console.log('🌱 Ensuring forum data idempotently...');

    // Prefer an existing admin/permanent user so ON DELETE CASCADE on test users cannot wipe posts
    let user = await prisma.user.findFirst({ where: { role: 'admin' } });
    if (!user) {
        user = await prisma.user.findFirst();
    }
    if (!user) {
        user = await prisma.user.create({
            data: {
                email: 'testuser@example.com',
                password: 'password123',
                mobile: '1234567890',
                firstName: 'Test',
                lastName: 'User',
            },
        });
    }

    const postsData = [
        {
            authorId: user.id,
            title: 'How to choose between HDFC and SBI for education loans?',
            content: 'I have offers from both banks for my MS in US. HDFC is offering 9.5% non-collateral, while SBI is 8.25% with collateral. Which one should I go for?',
            category: 'Education Loans',
            tags: ['HDFC', 'SBI', 'Comparison'],
            views: 124,
            likes: 12,
        },
        {
            authorId: user.id,
            title: 'Visa interview experience at Hyderabad Consulate',
            content: 'Just finished my F1 visa interview. It was quite smooth. They asked about my funding and why I chose this specific university. Total time inside was 2 hours.',
            category: 'Visa & Immigration',
            tags: ['F1', 'Interview', 'Hyderabad'],
            views: 450,
            likes: 45,
        },
        {
            authorId: user.id,
            title: 'Top universities for Data Science in Canada',
            content: 'I am looking for MS in Data Science programs in Canada for Fall 2026. So far I have shortlisted Toronto, UBC, and Waterloo. Any other suggestions?',
            category: 'Universities',
            tags: ['Canada', 'Data Science', 'Admissions'],
            views: 230,
            likes: 18,
        },
    ];

    for (const p of postsData) {
        const existing = await prisma.forumPost.findFirst({ where: { title: p.title } });
        if (!existing) {
            const created = await prisma.forumPost.create({ data: p });
            if (p.title.includes('HDFC and SBI')) {
                await prisma.forumComment.create({
                    data: {
                        postId: created.id,
                        authorId: user.id,
                        content: 'If you have collateral, SBI is much better due to the lower interest rate over 10 years.',
                    },
                });
            }
        }
    }

    console.log('✨ Forum data ensured!');
}

async function main() {
    try {
        await seedForum();
    } catch (error) {
        console.error('❌ Error seeding forum data:', error);
        throw error;
    } finally {
        await prisma.$disconnect();
    }
}

main();
