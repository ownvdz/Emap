module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: [
    // app/.env 의 값을 '@env' 모듈로 읽어옵니다. (.env는 저장소에 올리지 않음)
    ['module:react-native-dotenv', { moduleName: '@env', path: '.env', safe: false, allowUndefined: true }],
  ],
};
