import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
    if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DESTRUCTIVE_SEED !== 'true') {
        console.error('Refusing to run destructive clear-community script. Set NODE_ENV != production and ALLOW_DESTRUCTIVE_SEED=true only for local testing.');
        process.exit(1);
    }

    console.log('🗑️ Clearing community data...');

    await prisma.forumCommentLike.deleteMany();
    await prisma.postLike.deleteMany();
    await prisma.forumComment.deleteMany();
    await prisma.forumPost.deleteMany();
    await prisma.mentorBooking.deleteMany();
    await prisma.mentor.deleteMany();
    await prisma.eventRegistration.deleteMany();
    await prisma.communityEvent.deleteMany();
    await prisma.successStory.deleteMany();
    await prisma.communityResource.deleteMany();

    console.log('✅ Community data cleared');
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
