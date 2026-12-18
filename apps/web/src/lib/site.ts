export const site = {
  name:
    process.env.NEXT_PUBLIC_PLATFORM_NAME &&
    !/thi\.tmkhiem\.id\.vn/i.test(process.env.NEXT_PUBLIC_PLATFORM_NAME) &&
    !/hệ thống thi trực tuyến/i.test(process.env.NEXT_PUBLIC_PLATFORM_NAME)
      ? process.env.NEXT_PUBLIC_PLATFORM_NAME
      : 'RemyVN Education',
  school: process.env.NEXT_PUBLIC_SCHOOL_NAME || '',
  email: process.env.NEXT_PUBLIC_CONTACT_EMAIL || '',
  version: '0.1.0',
};
