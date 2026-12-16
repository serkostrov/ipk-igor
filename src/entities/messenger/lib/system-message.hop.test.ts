import { formatMessengerSystemBody } from "./system-message";

export const results = [
  formatMessengerSystemBody("Чат создан", () => "X") === "Чат создан",
  formatMessengerSystemBody(
    "Добавлен участник 89e7f833-f676-41bb-8c85-19f54b4b700e",
    (id) =>
      id === "89e7f833-f676-41bb-8c85-19f54b4b700e" ? "Иванов Иван" : id,
  ) === "Добавлен участник Иванов Иван",
  formatMessengerSystemBody(
    "Участник 89e7f833-f676-41bb-8c85-19f54b4b700e вышел из чата",
    () => "Петров Пётр",
  ) === "Участник Петров Пётр вышел из чата",
];
